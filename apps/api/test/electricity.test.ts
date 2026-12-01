import { beforeAll, describe, expect, test } from 'vitest'
import { sql } from '@hub/db'
import { GRID_SOURCES, type GridRegion } from '@hub/shared/factors'
import { addMember, createCompany, createTestApi, signUp, storedFactor, type Person, type TestCompany } from './support/test-api'

/*
  Choosing the electricity grid: the preview, moving existing entries (each
  status, automatic verification, history), fixing a wrong choice, refusing
  when something changed, and what happens to the company's sources.
  Rules: factors/electricity.ts.
*/

const api = createTestApi()
const grid = {} as Record<GridRegion, string>
let shared: Person

beforeAll(async () => {
  shared = await signUp(api, 'Ellie Electricity')
  const { rows } = await api.db.execute<{ id: string; key: string; library_code: string }>(sql`
    select id, key, library_code from emission_sources where library_code is not null`)
  for (const [region, source] of Object.entries(GRID_SOURCES)) {
    grid[region as GridRegion] = rows.find((row) => row.key === source.key && row.library_code === source.library)!.id
  }
})

const preview = async (person: Person, region: string) => {
  const response = await person.get(`/v1/company/electricity?region=${region}`)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}
const apply = (person: Person, region: string, move: string[], token: string) =>
  person.post('/v1/company/electricity', { region, move, token })

async function choose(person: Person, region: string, move: string[]) {
  const { token } = await preview(person, region)
  const response = await apply(person, region, move, token)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}

async function addKwh(person: Person, region: GridRegion, amount: number, period: string) {
  const added = await person.post('/v1/emissions/entries', { sourceId: grid[region], unit: 'kWh', amount, period })
  expect(added.status, JSON.stringify(added.body)).toBe(201)
  return added.body.id as string
}
const entry = async (person: Person, id: string) => (await person.get(`/v1/emissions/entries/${id}`)).body
const trackedIds = async (person: Person) =>
  new Set<string>((await person.get('/v1/company/sources')).body.sources.map((source: { id: string }) => source.id))

/** A company whose electricity was recorded with the UK's factors: a verified, a Pending and a rejected entry */
async function companyWithEntries() {
  const company: TestCompany = await createCompany(api, { admin: await signUp(api, 'Ada Admin') })
  const { admin } = company
  const verified = await addKwh(admin, 'uk', 1000, '2024-03')
  const pending = await addKwh(admin, 'uk', 500, '2023-03')
  const rejected = await addKwh(admin, 'uk', 99, '2024-04')
  expect((await admin.post(`/v1/emissions/entries/${verified}/verify`)).status).toBe(200)
  expect((await admin.post(`/v1/emissions/entries/${rejected}/reject`, { reason: 'Wrong bill' })).status).toBe(200)
  return { company, admin, verified, pending, rejected }
}

describe('the preview', () => {
  test('shows the entries that could move, with the factor of each year, and changes nothing', async () => {
    const { admin, verified } = await companyWithEntries()
    const before = await entry(admin, verified)
    const uk2024 = (await storedFactor(api, grid.uk, 'kWh', 2024))!
    const uk2023 = (await storedFactor(api, grid.uk, 'kWh', 2023))!

    const result = await preview(admin, 'peninsular')
    expect(result).toMatchObject({
      region: 'peninsular',
      currentRegion: null,
      startsTracking: true,
      stopsTrackingUk: true,
      requireVerification: true,
    })
    expect(result.grids).toHaveLength(1)
    expect(result.grids[0]).toMatchObject({ region: 'uk', entries: 3, verified: 1, kwh: 1500 }) // amounts without the rejected one
    expect(result.grids[0].currentKg).toBeCloseTo(1000 * uk2024 + 500 * uk2023, 5)
    expect(result.grids[0].newKg).toBeCloseTo(1000 * 0.74 + 500 * 0.76, 5)

    expect(await entry(admin, verified)).toEqual(before)
    expect((await preview(admin, 'peninsular')).token).toBe(result.token) // nothing changed: the same token
    expect((await preview(admin, 'uk')).grids).toEqual([]) // already there
    expect((await preview(admin, 'other')).grids).toEqual([]) // nowhere to move them to
  })

  test('is only for Admins, and about their own company', async () => {
    const { company, admin } = await companyWithEntries()
    const { token } = await preview(admin, 'sabah')
    for (const role of ['manager', 'member'] as const) {
      const person = await addMember(api, company, role)
      expect((await person.get('/v1/company/electricity?region=sabah')).status).toBe(403)
      expect((await apply(person, 'sabah', ['uk'], token)).status).toBe(403)
    }
    const outsider = (await createCompany(api)).admin
    expect((await preview(outsider, 'sabah')).grids).toEqual([])
    expect((await apply(outsider, 'sabah', ['uk'], token)).status).toBe(409)
    expect((await admin.get('/v1/company/electricity?region=mars')).status).toBe(400)
  })
})

describe('moving entries', () => {
  test('each gets its own year\'s factor; verified ones go back to Pending; the history says so', async () => {
    const { admin, verified, pending, rejected } = await companyWithEntries()
    const old = await entry(admin, verified)
    expect(await choose(admin, 'peninsular', ['uk'])).toEqual({ moved: 3, reopened: 1 })

    const moved = await entry(admin, verified)
    expect(moved).toMatchObject({
      status: 'pending',
      reviewedBy: null,
      reviewedAt: null,
      scope: 2,
      source: { id: grid.peninsular, category: 'Malaysia electricity' },
      amount: 1000,
      co2eKg: 740,
      kgCo2ePerUnit: 0.74,
      factorYear: 2024,
      factorOrigin: 'my-grid',
    })
    expect(moved.events.map((event: { action: string }) => event.action)).toEqual(['created', 'verified', 'updated', 'reopened'])
    expect(moved.events[2]).toMatchObject({
      actor: { id: admin.id },
      details: {
        electricityRegion: 'peninsular',
        changes: {
          source: { from: expect.stringMatching(/^UK electricity · /), to: expect.stringMatching(/^Malaysia electricity · .*Peninsular/) },
          factor: {
            from: { origin: 'uk-ghg', year: 2024, value: old.kgCo2ePerUnit },
            to: { origin: 'my-grid', year: 2024, value: 0.74 },
          },
          co2eKg: { from: old.co2eKg, to: 740 },
        },
      },
    })
    expect(await entry(admin, pending)).toMatchObject({ status: 'pending', co2eKg: 380, factorYear: 2023 })
    expect(await entry(admin, rejected)).toMatchObject({ status: 'rejected', rejectionReason: 'Wrong bill', kgCo2ePerUnit: 0.74 })
    expect((await entry(admin, rejected)).reviewedBy.id).toBe(admin.id)

    // The company's sources and setting
    const tracked = await trackedIds(admin)
    expect([tracked.has(grid.peninsular), tracked.has(grid.uk)]).toEqual([true, false])
    expect((await admin.get('/v1/company/settings')).body.electricityRegion).toBe('peninsular')
    // Only totals changed, not the number of entries
    expect((await admin.get('/v1/emissions/summary?year=2024')).body.byScope[2]).toBeCloseTo(740, 6)
  })

  test('with automatic verification they are verified again, automatically', async () => {
    const { admin, verified, pending } = await companyWithEntries()
    await admin.patch('/v1/company/settings', { requireVerification: false })
    expect((await preview(admin, 'sarawak')).requireVerification).toBe(false)
    expect(await choose(admin, 'sarawak', ['uk'])).toEqual({ moved: 3, reopened: 0 })
    const moved = await entry(admin, verified)
    expect(moved).toMatchObject({ status: 'verified', reviewedBy: null, co2eKg: 199 })
    expect(moved.reviewedAt).not.toBeNull()
    expect(moved.events.at(-1)).toMatchObject({ action: 'verified', actor: null, details: { automatic: true } })
    expect((await entry(admin, pending)).status).toBe('pending')
  })

  test('moving nothing only changes new entries', async () => {
    const { admin, verified } = await companyWithEntries()
    const before = await entry(admin, verified)
    expect(await choose(admin, 'sabah', [])).toEqual({ moved: 0, reopened: 0 })
    expect(await entry(admin, verified)).toEqual(before)
    expect((await trackedIds(admin)).has(grid.sabah)).toBe(true)
    // ...and the old ones can still be moved later
    expect((await preview(admin, 'sabah')).grids).toMatchObject([{ region: 'uk', entries: 3 }])
    expect(await choose(admin, 'sabah', ['uk'])).toEqual({ moved: 3, reopened: 1 })
    expect((await preview(admin, 'sabah')).grids).toEqual([])
  })

  test('a wrong choice can be fixed, one grid at a time', async () => {
    const { admin, verified, pending } = await companyWithEntries()
    await choose(admin, 'sarawak', ['uk'])
    await admin.post('/v1/company/sources', { sources: [{ sourceId: grid.uk, defaultUnit: 'kWh' }] })
    const london = await addKwh(admin, 'uk', 10, '2024-06') // really used in the UK

    const { grids } = await preview(admin, 'peninsular')
    expect(grids.map((g: { region: string }) => g.region)).toEqual(['sarawak', 'uk'])
    expect(await choose(admin, 'peninsular', ['sarawak'])).toEqual({ moved: 3, reopened: 0 })
    expect((await entry(admin, verified)).co2eKg).toBe(740)
    expect((await entry(admin, pending)).co2eKg).toBe(380)
    expect((await entry(admin, london)).source.id).toBe(grid.uk)
    // Sarawak stays tracked: the company may have a site there
    expect((await trackedIds(admin)).has(grid.sarawak)).toBe(true)
  })

  test("entries calculated with the company's own factor never move, and that source stays tracked", async () => {
    const company = await createCompany(api)
    const { admin } = company
    await admin.request('PUT', `/v1/company/sources/${grid.uk}/factors`, {
      unit: 'kWh',
      year: 2024,
      kgCo2ePerUnit: 0.01,
      reference: 'Green tariff contract',
    })
    const green = await addKwh(admin, 'uk', 100, '2024-05')
    const standard = await addKwh(admin, 'uk', 100, '2023-05')
    const result = await preview(admin, 'peninsular')
    expect(result).toMatchObject({ stopsTrackingUk: false, grids: [{ region: 'uk', entries: 1, kwh: 100 }] })
    expect(await choose(admin, 'peninsular', ['uk'])).toEqual({ moved: 1, reopened: 0 })
    expect(await entry(admin, green)).toMatchObject({ factorOrigin: 'company', co2eKg: 1, source: { id: grid.uk } })
    expect((await entry(admin, standard)).source.id).toBe(grid.peninsular)
    expect((await trackedIds(admin)).has(grid.uk)).toBe(true)
  })

  test("uses the company's own factor for the new grid, with its reference", async () => {
    const { admin, verified } = await companyWithEntries()
    await admin.post('/v1/company/sources', { sources: [{ sourceId: grid.peninsular }] })
    await admin.request('PUT', `/v1/company/sources/${grid.peninsular}/factors`, {
      unit: 'kWh',
      year: 2024,
      kgCo2ePerUnit: 0.5,
      reference: 'Green electricity tariff',
    })
    expect((await preview(admin, 'peninsular')).grids[0].newKg).toBeCloseTo(1000 * 0.5 + 500 * 0.76, 5)
    await choose(admin, 'peninsular', ['uk'])
    expect(await entry(admin, verified)).toMatchObject({
      co2eKg: 500,
      factorOrigin: 'company',
      factorReference: 'Green electricity tariff',
    })
  })
})

describe('nothing happens unless it is exactly what the Admin saw', () => {
  async function refused(change: (people: { admin: Person; verified: string; pending: string }) => Promise<unknown>) {
    const people = await companyWithEntries()
    const { admin, verified } = people
    const { token } = await preview(admin, 'peninsular')
    await change(people)
    const before = await entry(admin, verified)
    const response = await apply(admin, 'peninsular', ['uk'], token)
    expect([response.status, response.body.error.code]).toEqual([409, 'check_changed'])
    expect(await entry(admin, verified)).toEqual(before)
    expect((await admin.get('/v1/company/settings')).body.electricityRegion).toBeNull()
    expect((await trackedIds(admin)).has(grid.uk)).toBe(true)
  }

  test('a new entry', () => refused(({ admin }) => addKwh(admin, 'uk', 1, '2024-07')))
  test('a tiny change of an amount', () =>
    refused(({ admin, pending }) => admin.patch(`/v1/emissions/entries/${pending}`, { amount: 500.000001 })))
  test('an entry that was verified', () =>
    refused(({ admin, pending }) => admin.post(`/v1/emissions/entries/${pending}/verify`)))
  test('a different verification setting', () =>
    refused(({ admin }) => admin.patch('/v1/company/settings', { requireVerification: false })))

  test('the same confirmation twice only counts once', async () => {
    const { admin } = await companyWithEntries()
    const { token } = await preview(admin, 'peninsular')
    const results = await Promise.all([
      apply(admin, 'peninsular', ['uk'], token),
      apply(admin, 'peninsular', ['uk'], token),
    ])
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
  })

  test('a grid without entries to move is refused', async () => {
    const { admin } = await companyWithEntries()
    const { token } = await preview(admin, 'peninsular')
    expect((await apply(admin, 'peninsular', ['sabah'], token)).body.error.code).toBe('nothing_to_move')
    expect((await apply(admin, 'peninsular', ['peninsular'], token)).body.error.code).toBe('nothing_to_move')
    expect((await trackedIds(admin)).has(grid.peninsular)).toBe(false)
  })
})

describe('other choices', () => {
  test('another country: only the setting changes', async () => {
    const { admin, verified } = await companyWithEntries()
    const result = await preview(admin, 'other')
    expect(result).toMatchObject({ grids: [], startsTracking: false, stopsTrackingUk: false })
    await choose(admin, 'other', [])
    expect((await admin.get('/v1/company/settings')).body.electricityRegion).toBe('other')
    expect((await entry(admin, verified)).source.id).toBe(grid.uk)
    expect((await trackedIds(admin)).has(grid.uk)).toBe(true)
  })

  test('the limit of 300 sources is kept', async () => {
    const { admin } = await createCompany(api, { template: false })
    await api.db.execute(sql`
      insert into company_sources (organization_id, source_id)
      select (select active_organization_id from sessions where user_id = ${admin.id} limit 1), id
        from emission_sources where library_code = 'uk-ghg' and id <> ${grid.uk} order by sort_order limit 300`)
    const { token } = await preview(admin, 'peninsular')
    const response = await apply(admin, 'peninsular', [], token)
    expect([response.status, response.body.error.code]).toEqual([400, 'too_many_sources'])
    expect((await admin.get('/v1/company/settings')).body.electricityRegion).toBeNull()
  })
})

describe('new companies', () => {
  const electricity = async (region?: string) => {
    const { body } = await shared.get(`/v1/sector-templates/office${region ? `?region=${region}` : ''}`)
    return body.sources.filter((source: { category: string }) => / electricity$/.test(source.category))
  }

  test("start with their own grid's electricity source", async () => {
    expect((await electricity()).map((s: { id: string }) => s.id)).toEqual([grid.uk]) // as before
    for (const region of ['peninsular', 'sabah', 'sarawak', 'uk'] as const) {
      expect(await electricity(region)).toMatchObject([{ id: grid[region], defaultUnit: 'kWh' }])
    }
    expect(await electricity('other')).toEqual([])
    expect((await shared.get('/v1/sector-templates/office?region=mars')).status).toBe(400)
  })
})
