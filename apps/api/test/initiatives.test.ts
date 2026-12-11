import { describe, expect, test } from 'vitest'
import { addMember, createCompany, createTestApi, type Person, type TestCompany } from './support/test-api'

/*
  Reduction initiatives: who may do what (Admins and Managers manage, the
  people assigned update progress whatever their role, only Admins delete a
  cancelled one), sources and assignees from the company only, conflicts, the
  history, the list (filters, counts, keyset pages), and a target's plan
  (business-as-usual growth, what the initiatives save, the gap).
*/

const api = createTestApi()
const thisYear = new Date().getFullYear()
const BASE_YEAR = thisYear - 3

type Source = { id: string; scope: number; name: string; category: string }

/** A company that verifies entries automatically, with its diesel (Scope 1) and electricity (Scope 2) sources */
async function company() {
  const created = await createCompany(api)
  expect((await created.admin.patch('/v1/company/settings', { requireVerification: false })).status).toBe(200)
  const { body } = await created.admin.get(`/v1/company/sources?year=${BASE_YEAR}`)
  const list = body.sources as Source[]
  const diesel = list.find((s) => /Diesel \(average biofuel blend\)/.test(s.name))
  const electricity = list.find((s) => s.scope === 2)
  if (!diesel || !electricity) throw new Error('The template has no diesel or electricity')
  return { ...created, diesel: diesel.id, electricity: electricity.id }
}

let titles = 0
function input(changes: Record<string, unknown> = {}) {
  return {
    title: `Replace the diesel forklifts ${++titles}`,
    description: null,
    scope: 1,
    kgPerYear: 12_000,
    startYear: thisYear + 1,
    status: 'planned',
    progress: 0,
    sourceIds: [],
    assigneeIds: [],
    ...changes,
  }
}

async function addInitiative(person: Person, changes: Record<string, unknown> = {}) {
  const created = await person.post('/v1/initiatives', input(changes))
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  return created.body
}

/** The fields PATCH takes, from an initiative as the API returns it */
const editable = (initiative: any, changes: Record<string, unknown> = {}) => ({
  title: initiative.title,
  description: initiative.description,
  scope: initiative.scope,
  kgPerYear: initiative.kgPerYear,
  startYear: initiative.startYear,
  status: initiative.status,
  progress: initiative.progress,
  sourceIds: initiative.sources.map((s: { id: string }) => s.id),
  assigneeIds: initiative.assignees.map((p: { id: string }) => p.id),
  revision: initiative.revision,
  ...changes,
})

describe('who may do what', () => {
  test('everyone reads; Admins and Managers manage; only Admins delete, and only cancelled ones', async () => {
    const owner = await company()
    const manager = await addMember(api, owner, 'manager')
    const member = await addMember(api, owner, 'member')

    expect((await member.post('/v1/initiatives', input())).status).toBe(403)
    const created = await addInitiative(manager)
    expect(created).toMatchObject({ scope: 1, kgPerYear: 12_000, status: 'planned', revision: 1, createdBy: { name: manager.name } })

    expect((await member.get('/v1/initiatives')).body.items.map((i: { id: string }) => i.id)).toEqual([created.id])
    expect((await member.get(`/v1/initiatives/${created.id}`)).status).toBe(200)
    expect((await member.get(`/v1/initiatives/${created.id}/history`)).status).toBe(200)
    expect((await member.patch(`/v1/initiatives/${created.id}`, editable(created))).status).toBe(403)
    // Not assigned: no progress updates either
    expect((await member.post(`/v1/initiatives/${created.id}/progress`, { revision: 1, status: 'in_progress', progress: 10 })).status).toBe(403)

    // Another company sees nothing and changes nothing
    const other = await company()
    expect((await other.admin.get('/v1/initiatives')).body.items).toEqual([])
    expect((await other.admin.get(`/v1/initiatives/${created.id}`)).status).toBe(404)
    expect((await other.admin.patch(`/v1/initiatives/${created.id}`, editable(created))).status).toBe(404)
    expect((await other.admin.post(`/v1/initiatives/${created.id}/progress`, { revision: 1, status: 'done', progress: 100 })).status).toBe(404)
    expect((await other.admin.get(`/v1/initiatives/${created.id}/history`)).status).toBe(404)
    expect((await other.admin.delete(`/v1/initiatives/${created.id}`)).status).toBe(404)

    // Delete: Admin only, once cancelled
    expect((await manager.delete(`/v1/initiatives/${created.id}`)).status).toBe(403)
    const notCancelled = await owner.admin.delete(`/v1/initiatives/${created.id}`)
    expect(notCancelled.status).toBe(409)
    expect(notCancelled.body.error.code).toBe('not_cancelled')
    const cancelled = await manager.post(`/v1/initiatives/${created.id}/progress`, { revision: 1, status: 'cancelled', progress: 0 })
    expect(cancelled.status).toBe(200)
    expect((await owner.admin.delete(`/v1/initiatives/${created.id}`)).status).toBe(200)
    expect((await owner.admin.get(`/v1/initiatives/${created.id}`)).status).toBe(404)
  })

  test('the people assigned update progress, but neither cancel nor change anything else', async () => {
    const owner = await company()
    const member = await addMember(api, owner, 'member', 'Mia Member')
    const other = await addMember(api, owner, 'member', 'Otto Other')
    const created = await addInitiative(owner.admin, { assigneeIds: [member.id] })
    expect(created.assignees).toEqual([{ id: member.id, name: 'Mia Member', image: null }])

    const updated = await member.post(`/v1/initiatives/${created.id}/progress`, {
      revision: 1,
      status: 'in_progress',
      progress: 40,
      note: '  Two of five forklifts replaced  ',
    })
    expect(updated.status, JSON.stringify(updated.body)).toBe(200)
    expect(updated.body).toMatchObject({ status: 'in_progress', progress: 40, revision: 2, updatedBy: { name: 'Mia Member' } })

    // Not theirs to cancel; someone else not assigned can't update at all
    const cancel = await member.post(`/v1/initiatives/${created.id}/progress`, { revision: 2, status: 'cancelled', progress: 40 })
    expect(cancel.status).toBe(403)
    expect(cancel.body.error.message).toMatch(/Only Admins and Managers cancel/)
    expect((await other.post(`/v1/initiatives/${created.id}/progress`, { revision: 2, status: 'done', progress: 100 })).status).toBe(403)
    expect((await member.patch(`/v1/initiatives/${created.id}`, editable(updated.body, { title: 'Mine now' }))).status).toBe(403)

    // A cancelled one is out of their hands
    expect((await owner.admin.post(`/v1/initiatives/${created.id}/progress`, { revision: 2, status: 'cancelled', progress: 40 })).status).toBe(200)
    expect((await member.post(`/v1/initiatives/${created.id}/progress`, { revision: 3, status: 'in_progress', progress: 40 })).status).toBe(403)

    // A note alone is a log entry, without a new revision
    const noted = await owner.admin.post(`/v1/initiatives/${created.id}/progress`, { revision: 3, status: 'cancelled', progress: 40, note: 'Budget cut' })
    expect(noted.body.revision).toBe(3)

    const history = await member.get(`/v1/initiatives/${created.id}/history`)
    expect(history.body.items.map((item: { action: string }) => item.action)).toEqual(['progress', 'progress', 'progress', 'created'])
    expect(history.body.items[2]).toMatchObject({
      actor: { name: 'Mia Member' },
      details: { status: { before: 'planned', after: 'in_progress' }, progress: { before: 0, after: 40 }, note: 'Two of five forklifts replaced' },
    })
    expect(history.body.items[0].details).toEqual({ title: created.title, note: 'Budget cut' })
  })

  test('someone who leaves the company disappears from it and can do nothing', async () => {
    const owner = await company()
    const leaving = await addMember(api, owner, 'member', 'Leo Leaving')
    const created = await addInitiative(owner.admin, { assigneeIds: [leaving.id] })
    const removed = await owner.admin.post('/auth/organization/remove-member', { memberIdOrEmail: leaving.email, organizationId: owner.id })
    expect(removed.status).toBe(200)
    expect((await leaving.post(`/v1/initiatives/${created.id}/progress`, { revision: 1, status: 'done', progress: 100 })).status).toBe(403)
    // Still a member of another company: that must not keep them on this one's initiatives
    await createCompany(api, { admin: leaving, template: false })

    expect((await owner.admin.get(`/v1/initiatives/${created.id}`)).body.assignees).toEqual([])
    expect((await owner.admin.get('/v1/initiatives')).body.items[0].assignees).toEqual([])
    expect((await owner.admin.get('/v1/initiatives/people')).body.people.map((p: { id: string }) => p.id)).toEqual([owner.admin.id])
    // And can't be assigned again
    const again = await owner.admin.patch(`/v1/initiatives/${created.id}`, editable({ ...created, assignees: [{ id: leaving.id }] }))
    expect(again.status).toBe(400)
  })
})

describe('an initiative', () => {
  test('is checked: fields, sources of the company and the scope, people of the company', async () => {
    const owner = await company()
    const outsider = await company()
    const invalid = async (changes: Record<string, unknown>) => {
      const response = await owner.admin.post('/v1/initiatives', input(changes))
      expect(response.status, JSON.stringify(changes)).toBe(400)
      return response.body.error.message as string
    }
    expect(await invalid({ title: '  ' })).toMatch(/name/)
    expect(await invalid({ kgPerYear: 0 })).toMatch(/above 0/)
    expect(await invalid({ startYear: 1989 })).toMatch(/1990/)
    expect(await invalid({ progress: 120 })).toMatch(/0 to 100/)
    expect(await invalid({ scope: 4 })).toMatch(/Scope 1, 2 or 3/)
    expect(await invalid({ sourceIds: [owner.electricity] })).toMatch(/Scope 1 sources/)
    expect(await invalid({ sourceIds: [crypto.randomUUID()] })).toMatch(/tracks/)
    expect(await invalid({ assigneeIds: [outsider.admin.id] })).toMatch(/in your company/)
    expect((await owner.admin.post('/v1/initiatives', { ...input(), status: 'paused' })).status).toBe(400)

    // Another company's own source is refused like an unknown one (its name isn't revealed)
    const own = await outsider.admin.post('/v1/company/own-sources', {
      scope: 1,
      category: 'Process gases',
      name: 'Secret gas',
      unit: 'kg',
      value: { year: 2024, kgCo2ePerUnit: 1.5, reference: 'Supplier' },
    })
    expect(own.status, JSON.stringify(own.body)).toBe(201)
    expect(await invalid({ sourceIds: [own.body.id] })).not.toMatch(/Secret/)

    const created = await addInitiative(owner.admin, {
      title: '  Solar panels  ',
      description: '  On the warehouse roof  ',
      scope: 2,
      sourceIds: [owner.electricity],
      assigneeIds: [owner.admin.id],
    })
    expect(created).toMatchObject({ title: 'Solar panels', description: 'On the warehouse roof', scope: 2 })
    expect(created.sources).toHaveLength(1)
    expect(created.sources[0].id).toBe(owner.electricity)
  })

  test('changes need the latest revision; the history says what changed, by name', async () => {
    const owner = await company()
    const manager = await addMember(api, owner, 'manager', 'Max Manager')
    const created = await addInitiative(owner.admin, { sourceIds: [owner.diesel], assigneeIds: [owner.admin.id] })

    const changed = await manager.patch(
      `/v1/initiatives/${created.id}`,
      editable(created, { kgPerYear: 15_000, description: 'Five forklifts', sourceIds: [], assigneeIds: [manager.id] }),
    )
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(changed.body).toMatchObject({ kgPerYear: 15_000, revision: 2, sources: [], assignees: [{ name: 'Max Manager' }] })

    // Based on the old revision: refused, nothing changes
    const stale = await owner.admin.patch(`/v1/initiatives/${created.id}`, editable(created, { kgPerYear: 1 }))
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('initiative_changed')
    expect((await owner.admin.post(`/v1/initiatives/${created.id}/progress`, { revision: 1, status: 'done', progress: 100 })).status).toBe(409)

    // Nothing different: no new revision, no history entry
    expect((await manager.patch(`/v1/initiatives/${created.id}`, editable(changed.body))).body.revision).toBe(2)

    const history = await manager.get(`/v1/initiatives/${created.id}/history`)
    expect(history.body.items).toHaveLength(2)
    expect(history.body.items[0]).toMatchObject({
      action: 'updated',
      actor: { name: 'Max Manager' },
      details: {
        changed: ['description', 'kgPerYear'],
        before: { kgPerYear: 12_000 },
        after: { kgPerYear: 15_000 },
        assignees: { added: ['Max Manager'], removed: [owner.admin.name] },
      },
    })
    expect(history.body.items[0].details.sources.removed[0]).toMatch(/Diesel/)
    // The description's text isn't copied into the history
    expect(JSON.stringify(history.body.items[0].details)).not.toMatch(/Five forklifts/)
  })

  test('a source the company stopped tracking can stay, but not be added anew', async () => {
    const owner = await company()
    const created = await addInitiative(owner.admin, { sourceIds: [owner.diesel] })
    expect((await owner.admin.delete(`/v1/company/sources/${owner.diesel}`)).status).toBe(204)
    const kept = await owner.admin.patch(`/v1/initiatives/${created.id}`, editable(created, { progress: 10 }))
    expect(kept.status, JSON.stringify(kept.body)).toBe(200)
    expect((await owner.admin.post('/v1/initiatives', input({ sourceIds: [owner.diesel] }))).status).toBe(400)
  })
})

describe('the list', () => {
  test('filters by status, scope and "assigned to me", with counts', async () => {
    const owner = await company()
    const member = await addMember(api, owner, 'member')
    const a = await addInitiative(owner.admin, { scope: 1, assigneeIds: [member.id] })
    const b = await addInitiative(owner.admin, { scope: 2, status: 'in_progress' })
    const c = await addInitiative(owner.admin, { scope: 1, status: 'done', progress: 100 })
    const d = await addInitiative(owner.admin, { scope: 1, status: 'cancelled' })
    const ids = async (query: string) => (await member.get(`/v1/initiatives${query}`)).body.items.map((i: { id: string }) => i.id)

    const first = await member.get('/v1/initiatives')
    // Current = everything but cancelled, newest first
    expect(first.body.items.map((i: { id: string }) => i.id)).toEqual([c.id, b.id, a.id])
    expect(first.body.counts).toEqual({ planned: 1, in_progress: 1, done: 1, cancelled: 1 })
    expect(first.body.items[2]).toMatchObject({ sources: 0, assignees: [{ id: member.id }] })
    expect(await ids('?status=cancelled')).toEqual([d.id])
    expect(await ids('?status=in_progress')).toEqual([b.id])
    expect(await ids('?scope=1')).toEqual([c.id, a.id])
    expect((await member.get('/v1/initiatives?scope=1')).body.counts).toEqual({ planned: 1, in_progress: 0, done: 1, cancelled: 1 })
    expect(await ids('?mine=true')).toEqual([a.id])
    expect((await member.get('/v1/initiatives?mine=true')).body.counts).toEqual({ planned: 1, in_progress: 0, done: 0, cancelled: 0 })
    expect((await member.get('/v1/initiatives?cursor=nonsense')).status).toBe(400)
  })

  test('comes in pages of 30, each initiative once', async () => {
    const owner = await company()
    for (let i = 0; i < 32; i++) await addInitiative(owner.admin)
    const first = await owner.admin.get('/v1/initiatives')
    expect(first.body.items).toHaveLength(30)
    expect(first.body.nextCursor).toBeTruthy()
    const second = await owner.admin.get(`/v1/initiatives?cursor=${first.body.nextCursor}`)
    expect(second.body.items).toHaveLength(2)
    expect(second.body.nextCursor).toBeNull()
    expect(second.body.counts).toBeNull()
    const all = new Set([...first.body.items, ...second.body.items].map((i: { id: string }) => i.id))
    expect(all.size).toBe(32)
  })
})

describe("a target's plan", () => {
  /** A Scope 1 target (40% less in 4 years) on 1,000 litres of diesel in the base year */
  async function withTarget(owner: TestCompany & { diesel: string }, changes: Record<string, unknown> = {}) {
    const entry = await owner.admin.post('/v1/emissions/entries', { sourceId: owner.diesel, unit: 'litres', amount: 1_000, period: `${BASE_YEAR}-01` })
    expect(entry.status, JSON.stringify(entry.body)).toBe(201)
    const target = await owner.admin.post('/v1/targets', {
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
    })
    expect(target.status, JSON.stringify(target.body)).toBe(201)
    return target.body
  }

  test('counts the initiatives of its scopes by the target year, with business-as-usual growth', async () => {
    const owner = await company()
    const manager = await addMember(api, owner, 'manager')
    const member = await addMember(api, owner, 'member')
    const target = await withTarget(owner)
    const baseKg = target.progress.base.kg as number
    expect(target.growthPercent).toBeNull()

    const big = await addInitiative(owner.admin, { title: 'Big', kgPerYear: baseKg * 0.25, startYear: BASE_YEAR + 1 })
    const small = await addInitiative(owner.admin, { title: 'Small', kgPerYear: baseKg * 0.05, startYear: BASE_YEAR + 4 })
    const late = await addInitiative(owner.admin, { title: 'Late', kgPerYear: baseKg * 0.5, startYear: BASE_YEAR + 5 })
    await addInitiative(owner.admin, { title: 'Scope 2', scope: 2, kgPerYear: baseKg })
    await addInitiative(owner.admin, { title: 'Cancelled', status: 'cancelled', kgPerYear: baseKg })

    const read = await member.get(`/v1/targets/${target.id}`)
    const plan = read.body.plan
    expect(plan.initiatives.map((i: { id: string }) => i.id)).toEqual([late.id, big.id, small.id])
    expect(plan.figures.counted.map((i: { id: string }) => i.id)).toEqual([big.id, small.id])
    expect(plan.figures.later.map((i: { id: string }) => i.id)).toEqual([late.id])
    expect(plan.figures.bauKg).toBeCloseTo(baseKg, 6)
    expect(plan.figures.reductionKg).toBeCloseTo(baseKg * 0.3, 6)
    expect(plan.figures.planKg).toBeCloseTo(baseKg * 0.7, 6)
    expect(plan.figures.targetKg).toBeCloseTo(baseKg * 0.6, 6)
    expect(plan.figures.gapKg).toBeCloseTo(baseKg * 0.1, 6)
    expect(plan.figures.reaches).toBe(false)

    // The list stays lean: no plans in it
    expect((await member.get('/v1/targets')).body.targets[0].plan).toBeUndefined()

    // Growth: Admins and Managers, the latest revision, within reason
    const revision = read.body.revision
    expect((await member.put(`/v1/targets/${target.id}/plan`, { revision, growthPercent: 2 })).status).toBe(403)
    expect((await manager.put(`/v1/targets/${target.id}/plan`, { revision, growthPercent: 101 })).status).toBe(400)
    const grown = await manager.put(`/v1/targets/${target.id}/plan`, { revision, growthPercent: 2.005 })
    expect(grown.status, JSON.stringify(grown.body)).toBe(200)
    expect(grown.body.growthPercent).toBe(2.01)
    expect(grown.body.plan.figures.bauKg).toBeCloseTo(baseKg * 1.0201 ** 4, 6)
    expect(grown.body.plan.figures.growthKg).toBeGreaterThan(0)
    expect((await manager.put(`/v1/targets/${target.id}/plan`, { revision, growthPercent: 3 })).status).toBe(409)
    const history = await member.get(`/v1/targets/history?targetId=${target.id}`)
    expect(history.body.items[0]).toMatchObject({ action: 'plan', details: { growthPercent: { before: null, after: 2.01 } } })

    // Enough savings reach it; an initiative that runs is still counted when it's done
    const done = await owner.admin.post(`/v1/initiatives/${small.id}/progress`, { revision: 1, status: 'done', progress: 100 })
    expect(done.status).toBe(200)
    const reached = await addInitiative(owner.admin, { title: 'Enough', kgPerYear: baseKg * 0.3, startYear: BASE_YEAR + 2 })
    const after = (await member.get(`/v1/targets/${target.id}`)).body.plan.figures
    expect(after.counted.map((i: { id: string }) => i.id)).toContain(reached.id)
    expect(after.reaches).toBe(true)

    // Cleared again
    const cleared = await manager.put(`/v1/targets/${target.id}/plan`, { revision: grown.body.revision, growthPercent: null })
    expect(cleared.body.growthPercent).toBeNull()

    // An archived target's plan can't change
    const archived = await owner.admin.post(`/v1/targets/${target.id}/archive`)
    expect((await manager.put(`/v1/targets/${target.id}/plan`, { revision: archived.body.revision, growthPercent: 1 })).status).toBe(409)
  })

  test('an initiative names the current targets it counts toward', async () => {
    const owner = await company()
    const target = await withTarget(owner)
    const scope1 = await addInitiative(owner.admin)
    const scope2 = await addInitiative(owner.admin, { scope: 2 })
    expect((await owner.admin.get(`/v1/initiatives/${scope1.id}`)).body.targets).toEqual([{ id: target.id, name: target.name }])
    expect((await owner.admin.get(`/v1/initiatives/${scope2.id}`)).body.targets).toEqual([])
    await owner.admin.post(`/v1/targets/${target.id}/archive`)
    expect((await owner.admin.get(`/v1/initiatives/${scope1.id}`)).body.targets).toEqual([])
  })

  test('an intensity target lists the initiatives but has no figures', async () => {
    const owner = await company()
    const metric = await owner.admin.post('/v1/business-metrics', { name: 'Revenue', unit: 'MYR million' })
    expect((await owner.admin.put(`/v1/business-metrics/${metric.body.id}/values`, { values: [{ year: BASE_YEAR, value: 10 }] })).status).toBe(200)
    const target = await withTarget(owner, { kind: 'intensity', metricId: metric.body.id, name: 'Scope 1 intensity' })
    const initiative = await addInitiative(owner.admin)
    const plan = (await owner.admin.get(`/v1/targets/${target.id}`)).body.plan
    expect(plan.initiatives.map((i: { id: string }) => i.id)).toEqual([initiative.id])
    expect(plan.figures).toBeNull()
  })
})
