import { describe, expect, test } from 'vitest'
import { fitTrend, trendAt, trendOutlook, trendReachYear, trendYearlyPercent } from '@hub/shared/targets'
import { addMember, createCompany, createTestApi, type TestCompany } from './support/test-api'

/*
  Reduction targets: who may do what, the base year copied from VERIFIED
  entries, progress against the path, data gaps, "this year so far", this
  year's estimate and the trend, a base
  year whose figures changed (and updating it with a reason), conflicts,
  intensity targets with business metrics, archive and delete, and other
  companies.
*/

const api = createTestApi()
const thisYear = new Date().getFullYear()
const BASE_YEAR = thisYear - 3

type Source = { id: string; scope: number; name: string }

/** A company that verifies entries automatically */
async function company() {
  const created = await createCompany(api)
  expect((await created.admin.patch('/v1/company/settings', { requireVerification: false })).status).toBe(200)
  return created
}

async function sources({ admin }: TestCompany) {
  const { body } = await admin.get(`/v1/company/sources?year=${BASE_YEAR}`)
  const list = body.sources as Source[]
  const diesel = list.find((s) => /Diesel \(average biofuel blend\)/.test(s.name))
  const electricity = list.find((s) => s.scope === 2)
  if (!diesel || !electricity) throw new Error('The template has no diesel or electricity')
  return { diesel: diesel.id, electricity: electricity.id }
}

async function add(owner: TestCompany, sourceId: string, period: string, amount: number, unit = 'litres') {
  const added = await owner.admin.post('/v1/emissions/entries', { sourceId, unit, amount, period })
  expect(added.status, JSON.stringify(added.body)).toBe(201)
  return added.body as { id: string; co2eKg: number; status: string }
}

const sum = (entries: { co2eKg: number }[]) => entries.reduce((total, entry) => total + entry.co2eKg, 0)

function input(changes: Record<string, unknown> = {}) {
  return {
    name: 'Scope 1: 40% less',
    scopes: [1],
    kind: 'absolute',
    metricId: null,
    baseYear: BASE_YEAR,
    targetYear: BASE_YEAR + 4,
    reductionPercent: 40,
    preset: 'custom',
    milestones: [],
    notes: null,
    ...changes,
  }
}

/** A company with diesel in January of the base year and the two years after it */
async function withHistory(amounts = [1_000, 900, 600]) {
  const owner = await company()
  const { diesel } = await sources(owner)
  const entries = []
  for (const [index, amount] of amounts.entries()) entries.push(await add(owner, diesel, `${BASE_YEAR + index}-01`, amount))
  return { owner, diesel, entries }
}

async function setTarget(owner: TestCompany, changes: Record<string, unknown> = {}) {
  const created = await owner.admin.post('/v1/targets', input(changes))
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  return created.body
}

describe('who may do what', () => {
  test('everyone in the company reads; Admins and Managers set; Members and other companies cannot', async () => {
    const { owner } = await withHistory()
    const manager = await addMember(api, owner, 'manager')
    const member = await addMember(api, owner, 'member')

    expect((await member.post('/v1/targets', input())).status).toBe(403)
    const created = await manager.post('/v1/targets', input())
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = created.body.id

    const list = await member.get('/v1/targets')
    expect(list.status).toBe(200)
    expect(list.body.targets.map((t: { id: string }) => t.id)).toEqual([id])
    expect((await member.get(`/v1/targets/${id}`)).status).toBe(200)
    expect((await member.patch(`/v1/targets/${id}`, { ...input(), revision: created.body.revision })).status).toBe(403)
    expect((await member.post(`/v1/targets/${id}/rebase`, { revision: created.body.revision, reason: 'Late entries' })).status).toBe(403)
    expect((await member.post(`/v1/targets/${id}/archive`)).status).toBe(403)
    expect((await member.post('/v1/business-metrics', { name: 'Revenue', unit: 'MYR million' })).status).toBe(403)

    // Another company sees nothing and changes nothing
    const other = await company()
    expect((await other.admin.get('/v1/targets')).body.targets).toEqual([])
    expect((await other.admin.get(`/v1/targets/${id}`)).status).toBe(404)
    expect((await other.admin.patch(`/v1/targets/${id}`, { ...input(), revision: 1 })).status).toBe(404)
    expect((await other.admin.post(`/v1/targets/${id}/archive`)).status).toBe(404)
    expect((await other.admin.get(`/v1/targets/history?targetId=${id}`)).body.items).toEqual([])

    // Managers archive but don't delete for good
    expect((await manager.post(`/v1/targets/${id}/archive`)).status).toBe(200)
    expect((await manager.delete(`/v1/targets/${id}`)).status).toBe(403)
    expect((await owner.admin.delete(`/v1/targets/${id}`)).status).toBe(200)
  })
})

describe('setting a target', () => {
  test('the base year is copied from verified entries only; pending ones are counted apart', async () => {
    const { owner, diesel, entries } = await withHistory()
    // A pending entry in the base year doesn't count
    expect((await owner.admin.patch('/v1/company/settings', { requireVerification: true })).status).toBe(200)
    const pending = await add(owner, diesel, `${BASE_YEAR}-02`, 5_000)
    expect(pending.status).toBe('pending')

    const target = await setTarget(owner)
    expect(target.progress.base.kg).toBeCloseTo(entries[0]!.co2eKg, 6)
    expect(target.progress.base.pending).toBe(1)
    expect(target.progress.base.changed).toBe(false)
    expect(target.progress.targetValue).toBeCloseTo(entries[0]!.co2eKg * 0.6, 6)
  })

  test('a base year needs verified entries of those scopes, and must be a complete year', async () => {
    const { owner } = await withHistory()
    const noScope2 = await owner.admin.post('/v1/targets', input({ scopes: [2] }))
    expect(noScope2.status).toBe(400)
    expect(noScope2.body.error.message).toMatch(/no verified entries for Scope 2/)
    expect((await owner.admin.post('/v1/targets', input({ baseYear: BASE_YEAR - 1 }))).status).toBe(400)
    expect((await owner.admin.post('/v1/targets', input({ baseYear: thisYear, targetYear: thisYear + 5 }))).status).toBe(400)
    expect((await owner.admin.post('/v1/targets', input({ targetYear: BASE_YEAR }))).status).toBe(400)
    expect((await owner.admin.post('/v1/targets', input({ name: ' ' }))).status).toBe(400)
  })

  test('base years on offer: complete years with verified entries of the scopes', async () => {
    const { owner, entries } = await withHistory()
    await add(owner, (await sources(owner)).diesel, `${thisYear}-01`, 100)
    const { status, body } = await owner.admin.get('/v1/targets/base-years?scopes=1')
    expect(status).toBe(200)
    expect(body.years.map((y: { year: number }) => y.year)).toEqual([BASE_YEAR + 2, BASE_YEAR + 1, BASE_YEAR])
    expect(body.years.at(-1).kg).toBeCloseTo(entries[0]!.co2eKg, 6)
    expect((await owner.admin.get('/v1/targets/base-years?scopes=2')).body.years).toEqual([])
    expect((await owner.admin.get('/v1/targets/base-years?scopes=4')).status).toBe(400)
  })

  test("a preset's name stays only while the target meets it", async () => {
    const { owner } = await withHistory()
    const kept = await setTarget(owner, {
      scopes: [1, 2],
      preset: 'sbti_15',
      targetYear: BASE_YEAR + 5,
      reductionPercent: 21,
    })
    expect(kept.preset).toBe('sbti_15')
    const tooSlow = await setTarget(owner, { scopes: [1, 2], preset: 'sbti_15', targetYear: BASE_YEAR + 5, reductionPercent: 20 })
    expect(tooSlow.preset).toBe('custom')
  })
})

describe('progress', () => {
  test('each complete year against the path, and where the target stands', async () => {
    // 1,000 -> 900 (10% less after 1 of 4 years: the path asks 10%) -> 600 (40% less: achieved)
    const { owner, entries } = await withHistory([1_000, 900, 600])
    const target = await setTarget(owner)
    const [base, first, second] = target.progress.years
    expect(target.progress.years.map((y: { year: number }) => y.year)).toEqual([BASE_YEAR, BASE_YEAR + 1, BASE_YEAR + 2])
    expect(base.onTrack).toBeNull()
    expect(first.plannedPercent).toBeCloseTo(10)
    expect(first.kg).toBeCloseTo(entries[1]!.co2eKg, 6)
    // Factors differ a little by year, so the reduction isn't exactly 10%
    expect(first.reductionPercent).toBeCloseTo((1 - entries[1]!.co2eKg / entries[0]!.co2eKg) * 100, 6)
    expect(second.plannedPercent).toBeCloseTo(20)
    expect(target.progress.latest.year).toBe(BASE_YEAR + 2)
    expect(target.progress.status).toBe((1 - entries[2]!.co2eKg / entries[0]!.co2eKg) * 100 >= 39.95 ? 'achieved' : 'on_track')

    const behind = await withHistory([1_000, 1_100, 1_200])
    expect((await setTarget(behind.owner)).progress.status).toBe('behind')

    const fresh = await withHistory([1_000])
    expect((await setTarget(fresh.owner)).progress.status).toBe('no_data')
  })

  test('a source with fewer months than in the base year is a data gap', async () => {
    const owner = await company()
    const { diesel, electricity } = await sources(owner)
    for (const month of ['01', '02', '03']) {
      await add(owner, diesel, `${BASE_YEAR}-${month}`, 100)
      await add(owner, electricity, `${BASE_YEAR}-${month}`, 1_000, 'kWh')
    }
    await add(owner, diesel, `${BASE_YEAR + 1}-01`, 100)
    await add(owner, electricity, `${BASE_YEAR + 1}-01`, 1_000, 'kWh')
    await add(owner, electricity, `${BASE_YEAR + 1}-02`, 1_000, 'kWh')
    await add(owner, electricity, `${BASE_YEAR + 1}-03`, 1_000, 'kWh')

    const target = await setTarget(owner, { scopes: [1, 2] })
    const year = target.progress.years[1]
    expect(year.gaps).toHaveLength(1)
    expect(year.gaps[0]).toMatchObject({ sourceId: diesel, months: 1, baseMonths: 3 })
    expect(year.gaps[0].name).toMatch(/Diesel/)
    // Not in the base year itself, and only the target's scopes count
    expect(target.progress.years[0].gaps).toEqual([])
    const scope2 = await setTarget(owner, { scopes: [2] })
    expect(scope2.progress.years[1].gaps).toEqual([])
  })

  test('this year so far compares the same months of last year, only when last year has all of them', async () => {
    const { owner, diesel, entries } = await withHistory([1_000, 900, 800])
    const now = await add(owner, diesel, `${thisYear}-01`, 500)
    let target = await setTarget(owner)
    expect(target.progress.soFar).toMatchObject({ year: thisYear, months: [0], pending: 0 })
    expect(target.progress.soFar.kg).toBeCloseTo(now.co2eKg, 6)
    expect(target.progress.soFar.previousKg).toBeCloseTo(entries[2]!.co2eKg, 6)

    // February this year, but last year has no February: no comparison
    await add(owner, diesel, `${thisYear}-02`, 500)
    target = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(target.progress.soFar.months).toEqual([0, 1])
    expect(target.progress.soFar.previousKg).toBeNull()

    // A pending entry this year is counted apart, never in the figures (even in a month with verified ones)
    const february = target.progress.soFar.kg
    expect((await owner.admin.patch('/v1/company/settings', { requireVerification: true })).status).toBe(200)
    expect((await add(owner, diesel, `${thisYear}-01`, 2_000)).status).toBe('pending')
    target = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(target.progress.soFar).toMatchObject({ months: [0, 1], pending: 1 })
    expect(target.progress.soFar.kg).toBeCloseTo(february, 6)
  })
})

describe('projections', () => {
  test("this year's estimate: last year's other months scaled by this year so far", async () => {
    const { owner, diesel, entries } = await withHistory([1_000, 900, 600])
    const lastJuly = await add(owner, diesel, `${thisYear - 1}-07`, 400)
    const nowJanuary = await add(owner, diesel, `${thisYear}-01`, 300)
    let target = await setTarget(owner)

    // January now against January last year; July last year scaled the same way
    const ratio = nowJanuary.co2eKg / entries[2]!.co2eKg
    const expected = nowJanuary.co2eKg + lastJuly.co2eKg * ratio
    expect(target.progress.estimate).toMatchObject({ year: thisYear, months: [0], problem: null })
    expect(target.progress.estimate.soFarKg).toBeCloseTo(nowJanuary.co2eKg, 6)
    expect(target.progress.estimate.kg).toBeCloseTo(expected, 6)
    expect(target.progress.estimate.value).toBeCloseTo(expected, 6)
    const planned = target.progress.estimate.plannedValue
    expect(planned).toBeCloseTo(entries[0]!.co2eKg * (1 - 0.3), 6) // 3 of 4 years: 30% less
    expect(target.progress.estimate.onTrack).toBe(expected <= planned)

    // A pending entry changes nothing
    expect((await owner.admin.patch('/v1/company/settings', { requireVerification: true })).status).toBe(200)
    expect((await add(owner, diesel, `${thisYear}-01`, 5_000)).status).toBe('pending')
    target = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(target.progress.estimate.kg).toBeCloseTo(expected, 6)

    // A month last year doesn't have: nothing like for like, no estimate
    expect((await owner.admin.patch('/v1/company/settings', { requireVerification: false })).status).toBe(200)
    await add(owner, diesel, `${thisYear}-02`, 300)
    target = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(target.progress.estimate).toMatchObject({ months: [0, 1], kg: null, value: null, onTrack: null, problem: 'not_comparable' })
  })

  test('an estimate above the path says so', async () => {
    // Last year only January (600); this January 1,000: the whole year is about 1,000, the path asks 700
    const { owner, diesel } = await withHistory([1_000, 900, 600])
    await add(owner, diesel, `${thisYear}-01`, 1_000)
    const { estimate } = (await setTarget(owner)).progress
    expect(estimate.value).toBeGreaterThan(estimate.plannedValue)
    expect(estimate.onTrack).toBe(false)
    expect(estimate.reductionPercent).toBeLessThan(30)
  })

  test('no estimate before this year has verified entries', async () => {
    const { owner } = await withHistory([1_000, 900, 600])
    expect((await setTarget(owner)).progress.estimate).toBeNull()
  })

  test('the trend: a steady rate through three or more complete years, with its range and outlook', async () => {
    const { owner, entries } = await withHistory([1_000, 800, 650])
    const target = await setTarget(owner)
    const { trend, targetValue } = target.progress
    expect(trend.used).toEqual([BASE_YEAR, BASE_YEAR + 1, BASE_YEAR + 2])
    expect(trend.leftOut).toEqual([])

    // The same sums as the shared functions on the verified figures
    const fit = fitTrend(entries.map((entry, index) => ({ year: BASE_YEAR + index, value: entry.co2eKg })))!
    expect(trend.line.yearlyPercent).toBeCloseTo(trendYearlyPercent(fit), 6)
    expect(trend.line.yearlyPercent).toBeLessThan(0)
    // From the first year to the target year (BASE_YEAR + 4)
    expect(trend.line.points.map((point: { year: number }) => point.year)).toEqual([0, 1, 2, 3, 4].map((step) => BASE_YEAR + step))
    const atTarget = trendAt(fit, BASE_YEAR + 4)
    expect(trend.line.atTarget.value).toBeCloseTo(atTarget.value, 6)
    expect(trend.line.atTarget.low).toBeCloseTo(atTarget.low, 6)
    expect(trend.line.atTarget.high).toBeCloseTo(atTarget.high, 6)
    expect(trend.line.outlook).toBe(trendOutlook(atTarget, targetValue))
    expect(trend.line.reachYear).toBe(trendReachYear(fit, targetValue, thisYear))
  })

  test('years with data gaps are left out, and fewer than three years draw no line', async () => {
    const two = await withHistory([1_000, 900])
    const short = await setTarget(two.owner)
    expect(short.progress.trend).toEqual({ used: [BASE_YEAR, BASE_YEAR + 1], leftOut: [], line: null })

    // July in the base year: the two later years have fewer months, so only the base year is left
    const gaps = await withHistory([1_000, 900, 800])
    const target = await setTarget(gaps.owner)
    expect(target.progress.trend.line).not.toBeNull()
    await add(gaps.owner, gaps.diesel, `${BASE_YEAR}-07`, 1_000)
    const after = (await gaps.owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(after.progress.trend).toEqual({ used: [BASE_YEAR], leftOut: [BASE_YEAR + 1, BASE_YEAR + 2], line: null })
  })

  test('once the target year has passed the line stays, without an outlook', async () => {
    const { owner } = await withHistory([1_000, 900, 800])
    const target = await setTarget(owner, { targetYear: thisYear - 1, reductionPercent: 10 })
    expect(target.progress.trend.line).toMatchObject({ atTarget: null, outlook: null, reachYear: null })
    expect(target.progress.trend.line.points.at(-1).year).toBe(thisYear - 1)
  })

  test("an intensity target's estimate needs this year's business figure", async () => {
    const { owner, diesel, entries } = await withHistory([1_000, 900, 600])
    const metricId = (await owner.admin.post('/v1/business-metrics', { name: 'Output', unit: 'tonnes' })).body.id
    const values = [10, 10, 10].map((value, index) => ({ year: BASE_YEAR + index, value }))
    expect((await owner.admin.put(`/v1/business-metrics/${metricId}/values`, { values })).status).toBe(200)
    const now = await add(owner, diesel, `${thisYear}-01`, 300)
    const target = await setTarget(owner, { kind: 'intensity', metricId, reductionPercent: 20 })
    expect(target.progress.estimate).toMatchObject({ problem: 'metric_missing', value: null })
    expect(target.progress.estimate.kg).toBeCloseTo(now.co2eKg, 6) // January was all of last year

    expect(
      (await owner.admin.put(`/v1/business-metrics/${metricId}/values`, { values: [{ year: thisYear, value: 4 }] })).status,
    ).toBe(200)
    const after = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(after.progress.estimate.problem).toBeNull()
    expect(after.progress.estimate.value).toBeCloseTo(now.co2eKg / 4, 6)
    expect(after.progress.trend.used).toEqual([BASE_YEAR, BASE_YEAR + 1, BASE_YEAR + 2])
    expect(after.progress.trend.line.yearlyPercent).toBeCloseTo(
      trendYearlyPercent(fitTrend(entries.map((entry, index) => ({ year: BASE_YEAR + index, value: entry.co2eKg / 10 })))!),
      6,
    )
  })
})

describe('changing a target', () => {
  test('changed base year figures are shown, and updating them needs a reason that goes into the history', async () => {
    const { owner, diesel, entries } = await withHistory()
    const target = await setTarget(owner)
    const late = await add(owner, diesel, `${BASE_YEAR}-06`, 200)

    let read = (await owner.admin.get(`/v1/targets/${target.id}`)).body
    expect(read.progress.base.changed).toBe(true)
    expect(read.progress.base.kg).toBeCloseTo(entries[0]!.co2eKg, 6) // the copy doesn't move by itself
    expect(read.progress.base.currentKg).toBeCloseTo(entries[0]!.co2eKg + late.co2eKg, 6)

    expect((await owner.admin.post(`/v1/targets/${target.id}/rebase`, { revision: read.revision, reason: '  ' })).status).toBe(400)
    expect((await owner.admin.post(`/v1/targets/${target.id}/rebase`, { revision: read.revision - 1, reason: 'x' })).status).toBe(409)
    const rebased = await owner.admin.post(`/v1/targets/${target.id}/rebase`, {
      revision: read.revision,
      reason: 'June diesel was entered late',
    })
    expect(rebased.status).toBe(200)
    read = rebased.body
    expect(read.progress.base.changed).toBe(false)
    expect(read.progress.base.kg).toBeCloseTo(entries[0]!.co2eKg + late.co2eKg, 6)

    const history = (await owner.admin.get(`/v1/targets/history?targetId=${target.id}`)).body.items
    expect(history.map((event: { action: string }) => event.action)).toEqual(['rebased', 'created'])
    expect(history[0].details.reason).toBe('June diesel was entered late')
    expect(history[0].details.baseKg.after).toBeCloseTo(entries[0]!.co2eKg + late.co2eKg, 6)
  })

  test('a change sends the revision it was based on; a new base year copies its figures again', async () => {
    const { owner, entries } = await withHistory()
    const target = await setTarget(owner)
    const stale = await owner.admin.patch(`/v1/targets/${target.id}`, { ...input({ reductionPercent: 50 }), revision: 0 })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('target_changed')

    const changed = await owner.admin.patch(`/v1/targets/${target.id}`, {
      ...input({ baseYear: BASE_YEAR + 1, reductionPercent: 35 }),
      revision: target.revision,
      reason: 'New production line from that year',
    })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(changed.body.progress.base.kg).toBeCloseTo(entries[1]!.co2eKg, 6)
    expect(changed.body.revision).toBe(target.revision + 1)

    const [event] = (await owner.admin.get(`/v1/targets/history?targetId=${target.id}`)).body.items
    expect(event).toMatchObject({
      action: 'updated',
      details: {
        reason: 'New production line from that year',
        changed: ['baseYear', 'reductionPercent'],
        before: { baseYear: BASE_YEAR, reductionPercent: 40 },
        after: { baseYear: BASE_YEAR + 1, reductionPercent: 35 },
      },
    })

    // Archived: restore first
    expect((await owner.admin.post(`/v1/targets/${target.id}/archive`)).status).toBe(200)
    const archived = await owner.admin.patch(`/v1/targets/${target.id}`, { ...input(), revision: changed.body.revision + 1 })
    expect(archived.status).toBe(409)
    expect(archived.body.error.code).toBe('archived')
  })

  test('only archived targets are deleted, and the history still names them', async () => {
    const { owner } = await withHistory()
    const target = await setTarget(owner, { name: 'Diesel down' })
    expect((await owner.admin.delete(`/v1/targets/${target.id}`)).status).toBe(409)
    expect((await owner.admin.post(`/v1/targets/${target.id}/archive`)).body.archivedAt).not.toBeNull()
    expect((await owner.admin.post(`/v1/targets/${target.id}/restore`)).body.archivedAt).toBeNull()
    await owner.admin.post(`/v1/targets/${target.id}/archive`)
    expect((await owner.admin.delete(`/v1/targets/${target.id}`)).status).toBe(200)
    expect((await owner.admin.get(`/v1/targets/${target.id}`)).status).toBe(404)
    const history = (await owner.admin.get('/v1/targets/history')).body.items
    expect(history[0]).toMatchObject({ action: 'deleted', targetId: null, details: { name: 'Diesel down' } })
  })
})

describe('intensity targets', () => {
  test('divided by a business metric with yearly values', async () => {
    const { owner, entries } = await withHistory([1_000, 1_100, 1_200])
    const metric = await owner.admin.post('/v1/business-metrics', { name: 'Revenue', unit: 'MYR million' })
    expect(metric.status).toBe(201)
    expect((await owner.admin.post('/v1/business-metrics', { name: 'revenue', unit: 'x' })).status).toBe(409)
    const metricId = metric.body.id

    const intensity = input({ kind: 'intensity', metricId, reductionPercent: 20 })
    const noValue = await owner.admin.post('/v1/targets', intensity)
    expect(noValue.status).toBe(400)
    expect(noValue.body.error.message).toMatch(/Enter Revenue for/)

    const values = await owner.admin.put(`/v1/business-metrics/${metricId}/values`, {
      values: [
        { year: BASE_YEAR, value: 10 },
        { year: BASE_YEAR + 1, value: 20 },
      ],
    })
    expect(values.status, JSON.stringify(values.body)).toBe(200)
    expect(values.body.values).toEqual([
      { year: BASE_YEAR, value: 10 },
      { year: BASE_YEAR + 1, value: 20 },
    ])

    const target = await setTarget(owner, intensity)
    // Emissions grew but revenue doubled: intensity fell
    const [base, first, second] = target.progress.years
    expect(base.value).toBeCloseTo(entries[0]!.co2eKg / 10, 6)
    expect(first.value).toBeCloseTo(entries[1]!.co2eKg / 20, 6)
    expect(first.reductionPercent).toBeGreaterThan(40)
    // No revenue for the year after: no value, so the latest year with one counts
    expect(second.value).toBeNull()
    expect(target.progress.latest.year).toBe(BASE_YEAR + 1)
    expect(target.progress.status).toBe('achieved')
    expect(target.progress.soFar).toBeNull()

    // A changed base year value shows like changed emissions
    await owner.admin.put(`/v1/business-metrics/${metricId}/values`, { values: [{ year: BASE_YEAR, value: 12 }] })
    expect((await owner.admin.get(`/v1/targets/${target.id}`)).body.progress.base.changed).toBe(true)

    // The base year value can't be removed, nor the metric while a target uses it
    const clear = await owner.admin.put(`/v1/business-metrics/${metricId}/values`, { values: [{ year: BASE_YEAR, value: null }] })
    expect(clear.status).toBe(409)
    expect((await owner.admin.put(`/v1/business-metrics/${metricId}/values`, { values: [{ year: BASE_YEAR + 1, value: null }] })).status).toBe(200)
    expect((await owner.admin.delete(`/v1/business-metrics/${metricId}`)).status).toBe(409)
    const list = await owner.admin.get('/v1/targets')
    expect(list.body.metrics).toEqual([
      expect.objectContaining({ id: metricId, name: 'Revenue', targets: 1, values: [{ year: BASE_YEAR, value: 12 }] }),
    ])

    // Other companies can't touch it
    const other = await company()
    expect((await other.admin.put(`/v1/business-metrics/${metricId}/values`, { values: [{ year: BASE_YEAR, value: 1 }] })).status).toBe(404)
    expect((await other.admin.post('/v1/targets', { ...intensity, baseYear: BASE_YEAR })).status).toBe(400)
  })

  test('values: no future years, positive numbers, each year once', async () => {
    const owner = await company()
    const { body } = await owner.admin.post('/v1/business-metrics', { name: 'Production', unit: 'tonnes' })
    const put = (values: unknown[]) => owner.admin.put(`/v1/business-metrics/${body.id}/values`, { values })
    expect((await put([{ year: thisYear + 1, value: 5 }])).status).toBe(400)
    expect((await put([{ year: thisYear, value: 0 }])).status).toBe(400)
    expect((await put([{ year: thisYear, value: 1 }, { year: thisYear, value: 2 }])).status).toBe(400)
    expect((await put([{ year: thisYear, value: 2.5 }])).status).toBe(200)
    expect((await owner.admin.patch(`/v1/business-metrics/${body.id}`, { name: 'Output', unit: 'tonnes' })).body.name).toBe('Output')
    expect((await owner.admin.delete(`/v1/business-metrics/${body.id}`)).status).toBe(200)
    const actions = (await owner.admin.get('/v1/targets/history')).body.items.map((e: { action: string }) => e.action)
    expect(actions).toEqual(['metric_deleted', 'metric_updated', 'metric_values', 'metric_created'])
  })
})

test('a sum check: the base copies exactly what the entries add up to', async () => {
  const owner = await company()
  const { diesel, electricity } = await sources(owner)
  const entries = [
    await add(owner, diesel, `${BASE_YEAR}-03`, 123.45),
    await add(owner, electricity, `${BASE_YEAR}-04`, 6_789, 'kWh'),
  ]
  const target = await setTarget(owner, { scopes: [1, 2] })
  expect(target.progress.base.kg).toBeCloseTo(sum(entries), 6)
})
