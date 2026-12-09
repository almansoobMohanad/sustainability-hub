import { beforeAll, describe, expect, test } from 'vitest'
import { sql } from '@hub/db'
import { GRID_SOURCES, OWN_FACTOR_LIMITS } from '@hub/shared/factors'
import { addMember, createCompany, createTestApi, storedFactor, type Person, type TestCompany } from './support/test-api'

/*
  A company's own emission sources and factors: which value applies in which
  year, who may change them, that other companies never see them, the rules for
  names, archiving and deleting, what entries and imports store, and history.
  Rules: factors/own-factors.ts and factors/factor-values.ts.
*/

const api = createTestApi()
const thisYear = new Date().getFullYear()

type Source = {
  id: string
  name: string
  category: string
  scope: number
  own: boolean
  factors: { unit: string; year: number; kgCo2ePerUnit: number; origin: string; reference: string | null }[]
}

let company: TestCompany
let admin: Person
let manager: Person
let member: Person
let outsider: Person
let diesel: Source

const value = (changes: object = {}) => ({ year: 2024, kgCo2ePerUnit: 1.5, reference: 'Supplier certificate', ...changes })
let names = 0
const newSource = (changes: object = {}) => ({
  scope: 1,
  category: 'Process gases',
  name: `Gas mix ${++names}`,
  unit: 'kg',
  value: value(),
  ...changes,
})

async function addSource(person: Person, changes: object = {}) {
  const created = await person.post('/v1/company/own-sources', newSource(changes))
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  return created.body.id as string
}

async function sourceIn(person: Person, id: string, year: number): Promise<Source | undefined> {
  const { body } = await person.get(`/v1/company/sources?year=${year}`)
  return body.sources.find((source: Source) => source.id === id)
}

const factorIn = async (id: string, unit: string, year: number) =>
  (await sourceIn(admin, id, year))?.factors.find((factor) => factor.unit === unit)

const factorsOf = async (id: string) => (await admin.get(`/v1/company/sources/${id}/factors`)).body
const setValue = (person: Person, id: string, changes: object) =>
  person.request('PUT', `/v1/company/sources/${id}/factors`, { unit: 'kg', ...value(), ...changes })

async function addEntry(person: Person, sourceId: string, unit: string, amount: number, period: string) {
  const added = await person.post('/v1/emissions/entries', { sourceId, unit, amount, period })
  expect(added.status, JSON.stringify(added.body)).toBe(201)
  return added.body
}

beforeAll(async () => {
  company = await createCompany(api)
  admin = company.admin
  manager = await addMember(api, company, 'manager', 'Mia Manager')
  member = await addMember(api, company, 'member', 'Max Member')
  outsider = (await createCompany(api)).admin
  const { body } = await admin.get('/v1/company/sources?year=2025')
  diesel = body.sources.find((s: Source) => s.category === 'Fuels' && /Diesel \(average biofuel blend\)/.test(s.name))
})

describe('an own source', () => {
  test('is tracked straight away, with its factor, after the built-in sources of its scope', async () => {
    const id = await addSource(manager, { category: '  Process   gases ', name: 'CO2\n for   welding' })
    const { body } = await member.get('/v1/company/sources?year=2024')
    const scope1 = body.sources.filter((source: Source) => source.scope === 1)
    expect(scope1.at(-1)).toMatchObject({
      id,
      own: true,
      category: 'Process gases', // tidied
      name: 'CO2 for welding',
      defaultUnit: 'kg',
      factors: [{ unit: 'kg', year: 2024, kgCo2ePerUnit: 1.5, origin: 'company', reference: 'Supplier certificate' }],
    })
    expect(scope1[0].own).toBe(false)
  })

  test('its value applies from its year until a newer one, and its earliest also covers earlier years', async () => {
    const id = await addSource(admin, { value: value({ year: 2022, kgCo2ePerUnit: 2 }) })
    expect((await setValue(manager, id, { year: 2024, kgCo2ePerUnit: 4 })).body).toEqual({ changed: true, saved: 1 })
    const used = async (year: number) => {
      const factor = await factorIn(id, 'kg', year)
      return [factor?.year, factor?.kgCo2ePerUnit]
    }
    expect(await used(2020)).toEqual([2022, 2])
    expect(await used(2022)).toEqual([2022, 2])
    expect(await used(2023)).toEqual([2022, 2])
    expect(await used(2024)).toEqual([2024, 4])
    expect(await used(thisYear)).toEqual([2024, 4])
  })

  test('keeps its unit, and at least one factor', async () => {
    const id = await addSource(admin)
    expect((await setValue(admin, id, { unit: 'litres' })).body.error.code).toBe('unit_not_available')
    const { values, units, builtIn } = await factorsOf(id)
    expect(units).toEqual(['kg'])
    expect(builtIn).toEqual([])
    const last = await admin.delete(`/v1/company/sources/${id}/factors/${values[0].id}`)
    expect([last.status, last.body.error.code]).toEqual([409, 'last_value'])
  })

  test('can be renamed, but not to a name that is already used', async () => {
    const [first, second] = [await addSource(admin, { name: 'Rename me' }), await addSource(admin, { name: 'Taken name' })]
    const taken = await manager.patch(`/v1/company/own-sources/${first}`, { category: 'PROCESS gases', name: 'taken  NAME' })
    expect([taken.status, taken.body.error.code]).toEqual([409, 'name_taken'])
    expect((await manager.patch(`/v1/company/own-sources/${first}`, { category: 'Gases', name: 'New name' })).status).toBe(200)
    expect(await sourceIn(member, first, 2024)).toMatchObject({ category: 'Gases', name: 'New name', scope: 1 })
    // Only the capitals change: still its own name
    expect((await admin.patch(`/v1/company/own-sources/${second}`, { category: 'Process gases', name: 'TAKEN name' })).status).toBe(200)
  })

  test("can't have the name of a built-in source", async () => {
    const { body, status } = await admin.post(
      '/v1/company/own-sources',
      newSource({ category: diesel.category.toUpperCase(), name: diesel.name }),
    )
    expect([status, body.error.code]).toEqual([409, 'name_taken'])
  })

  test('two identical requests at the same moment make one source', async () => {
    const source = newSource({ name: 'Only once' })
    const results = await Promise.all([admin.post('/v1/company/own-sources', source), manager.post('/v1/company/own-sources', source)])
    expect(results.map((result) => result.status).sort()).toEqual([201, 409])
  })

  test('is archived by no longer tracking it, and can be restored with its factors', async () => {
    const id = await addSource(admin, { name: 'Seasonal gas' })
    await setValue(admin, id, { year: 2025, kgCo2ePerUnit: 9 })
    expect((await manager.delete(`/v1/company/sources/${id}`)).status).toBe(204)
    expect(await sourceIn(admin, id, 2025)).toBeUndefined()
    const archived = (await member.get('/v1/company/own-sources/archived')).body.sources
    expect(archived.find((source: { id: string }) => source.id === id)).toEqual({
      id,
      scope: 1,
      category: 'Process gases',
      name: 'Seasonal gas',
      unit: 'kg',
      used: false,
    })
    // Its name stays taken, and its factors can't change until it's restored
    expect((await admin.post('/v1/company/own-sources', newSource({ name: 'seasonal gas' }))).status).toBe(409)
    expect((await setValue(admin, id, { year: 2023 })).body.error.code).toBe('source_not_tracked')
    expect((await admin.post('/v1/company/sources', { sources: [{ sourceId: id, defaultUnit: 'kg' }] })).body).toEqual({ added: 1 })
    expect((await factorIn(id, 'kg', 2025))?.kgCo2ePerUnit).toBe(9)
    const left = (await member.get('/v1/company/own-sources/archived')).body.sources
    expect(left.some((source: { id: string }) => source.id === id)).toBe(false)
  })

  test('can be deleted only when no entry uses it', async () => {
    const [unused, used] = [await addSource(admin), await addSource(admin)]
    await addEntry(member, used, 'kg', 10, '2024-05')
    const refused = await admin.delete(`/v1/company/own-sources/${used}`)
    expect([refused.status, refused.body.error.code]).toEqual([409, 'source_used'])
    await admin.delete(`/v1/company/sources/${used}`)
    const archived = (await admin.get('/v1/company/own-sources/archived')).body.sources
    expect(archived.find((source: { id: string }) => source.id === used).used).toBe(true)

    expect((await manager.delete(`/v1/company/own-sources/${unused}`)).status).toBe(204)
    expect((await admin.get(`/v1/company/sources/${unused}/factors`)).status).toBe(404)
    // The history keeps what was deleted, and by whom
    const { rows } = await api.db.execute<{ actor_id: string; details: { source: string } }>(sql`
      select actor_id, details from company_factor_events
       where organization_id = ${company.id} and action = 'source_deleted' and details->>'sourceId' = ${unused}`)
    expect(rows).toEqual([{ actor_id: manager.id, details: expect.objectContaining({ source: expect.stringMatching(/^Process gases · /) }) }])
  })

  test('built-in sources can never be renamed or deleted', async () => {
    expect((await admin.patch(`/v1/company/own-sources/${diesel.id}`, { category: 'Mine', name: 'Mine' })).status).toBe(404)
    expect((await admin.delete(`/v1/company/own-sources/${diesel.id}`)).status).toBe(404)
  })
})

describe('an own factor for a built-in source', () => {
  test('replaces the built-in one of its year; other years keep theirs; removing it brings that back', async () => {
    const before = await storedFactor(api, diesel.id, 'litres', 2023)
    const builtIn2025 = await storedFactor(api, diesel.id, 'litres', 2025)
    expect((await setValue(manager, diesel.id, { unit: 'litres', year: 2024, kgCo2ePerUnit: 3.21 })).status).toBe(200)

    expect(await factorIn(diesel.id, 'litres', 2023)).toMatchObject({ year: 2023, kgCo2ePerUnit: before, origin: 'uk-ghg', reference: null })
    expect(await factorIn(diesel.id, 'litres', 2024)).toMatchObject({ year: 2024, kgCo2ePerUnit: 3.21, origin: 'company' })
    // 2025 has a built-in factor of its own, which is closer than the own 2024 one
    expect(await factorIn(diesel.id, 'litres', 2025)).toMatchObject({ year: 2025, kgCo2ePerUnit: builtIn2025, origin: 'uk-ghg' })
    // Its other units, and the order of the units, stay the same
    const source = await sourceIn(admin, diesel.id, 2024)
    expect(source!.factors.map((factor) => factor.unit)).toEqual(diesel.factors.map((factor) => factor.unit))
    expect(source!.factors.filter((factor) => factor.origin === 'company')).toHaveLength(1)

    const { values, builtIn, source: info } = await factorsOf(diesel.id)
    expect(info).toMatchObject({ own: false, tracked: true })
    expect(values).toMatchObject([{ unit: 'litres', year: 2024, updatedBy: { id: manager.id, name: 'Mia Manager' } }])
    expect(builtIn).toContainEqual({ unit: 'litres', year: 2025, kgCo2ePerUnit: builtIn2025, origin: 'uk-ghg' })

    expect((await admin.delete(`/v1/company/sources/${diesel.id}/factors/${values[0].id}`)).status).toBe(204)
    expect(await factorIn(diesel.id, 'litres', 2025)).toMatchObject({ year: 2025, kgCo2ePerUnit: builtIn2025, origin: 'uk-ghg' })
  })

  test("only in units the source has, and only for sources the company tracks", async () => {
    expect((await setValue(admin, diesel.id, { unit: 'bathtubs' })).body.error.code).toBe('unit_not_available')
    const tracked = new Set((await admin.get('/v1/company/sources')).body.sources.map((source: Source) => source.id))
    const { body } = await admin.get('/v1/emission-sources?scope=1&limit=50')
    const other = body.items.find((source: Source) => !tracked.has(source.id))
    const refused = await setValue(admin, other.id, { unit: other.factors[0].unit })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'source_not_tracked'])
  })

  test('saving the same value again changes nothing', async () => {
    const id = await addSource(admin)
    expect((await setValue(manager, id, {})).body).toEqual({ changed: false, saved: 0 })
    expect((await setValue(manager, id, { notes: 'Checked' })).body).toEqual({ changed: true, saved: 1 })
    expect((await factorsOf(id)).values).toHaveLength(1)
  })
})

describe('several years at once', () => {
  const years = (from: number, to: number, factor = (year: number) => year - 2000) =>
    Array.from({ length: to - from + 1 }, (_, index) => ({ year: from + index, kgCo2ePerUnit: factor(from + index) }))

  test('a new source with five years: each year has its own factor, the latest carries on', async () => {
    const id = await addSource(admin, { value: value({ year: 2017, kgCo2ePerUnit: 17 }), otherYears: years(2018, 2021) })
    const { values } = await factorsOf(id)
    expect(values.map((v: { year: number }) => v.year).sort()).toEqual([2017, 2018, 2019, 2020, 2021])
    expect(values.every((v: { reference: string }) => v.reference === 'Supplier certificate')).toBe(true)
    expect(await factorIn(id, 'kg', 2019)).toMatchObject({ year: 2019, kgCo2ePerUnit: 19 })
    expect(await factorIn(id, 'kg', 2024)).toMatchObject({ year: 2021, kgCo2ePerUnit: 21 })
    // One history line per year, oldest first after "added the source"
    const { body } = await admin.get(`/v1/company/sources/${id}/factors/history`)
    const added = body.items.filter((item: { action: string }) => item.action === 'factor_added')
    expect(added.map((item: { details: { year: number } }) => item.details.year).reverse()).toEqual([2017, 2018, 2019, 2020, 2021])
  })

  test('adds new years and changes existing ones together; unchanged years are not counted', async () => {
    const id = await addSource(admin, { value: value({ year: 2020, kgCo2ePerUnit: 20 }) })
    const saved = await setValue(manager, id, { year: 2020, kgCo2ePerUnit: 20, otherYears: years(2021, 2023) })
    expect(saved.body).toEqual({ changed: true, saved: 3 })
    const changed = await setValue(manager, id, { year: 2020, kgCo2ePerUnit: 99, otherYears: years(2021, 2023) })
    expect(changed.body).toEqual({ changed: true, saved: 1 })
    expect((await setValue(manager, id, { year: 2020, kgCo2ePerUnit: 99, otherYears: years(2021, 2023) })).body).toEqual({ changed: false, saved: 0 })
    expect(await factorIn(id, 'kg', 2020)).toMatchObject({ kgCo2ePerUnit: 99 })
  })

  test('for a built-in source too', async () => {
    const saved = await setValue(admin, diesel.id, { unit: 'litres', year: 2019, kgCo2ePerUnit: 2.5, otherYears: [{ year: 2020, kgCo2ePerUnit: 2.6 }] })
    expect(saved.body).toEqual({ changed: true, saved: 2 })
    expect(await factorIn(diesel.id, 'litres', 2020)).toMatchObject({ year: 2020, kgCo2ePerUnit: 2.6, origin: 'company' })
    for (const { id } of (await factorsOf(diesel.id)).values) await admin.delete(`/v1/company/sources/${diesel.id}/factors/${id}`)
  })

  test('all or nothing: a repeated or future year, or too many, saves none of them', async () => {
    const id = await addSource(admin, { value: value({ year: 2010 }) })
    const twice = await setValue(admin, id, { year: 2011, otherYears: [{ year: 2012, kgCo2ePerUnit: 1 }, { year: 2011, kgCo2ePerUnit: 2 }] })
    expect([twice.status, twice.body.error.code]).toEqual([400, 'invalid_request'])
    const future = await setValue(admin, id, { year: 2011, otherYears: [{ year: thisYear + 2, kgCo2ePerUnit: 1 }] })
    expect(future.status).toBe(400)
    const many = await setValue(admin, id, { year: 1990, otherYears: years(1991, 1991 + OWN_FACTOR_LIMITS.yearsAtOnce - 1) })
    expect(many.status).toBe(400)
    expect((await factorsOf(id)).values).toHaveLength(1)
    const sameYearNew = await admin.post('/v1/company/own-sources', newSource({ otherYears: [{ year: 2024, kgCo2ePerUnit: 3 }] }))
    expect(sameYearNew.status).toBe(400)
  })

  test('the 100 own factors of a source count every new year', async () => {
    const other = await createCompany(api, { template: false })
    const id = await addSource(other.admin, { value: value({ year: 2000 }) })
    await api.db.execute(sql`
      insert into company_factors (organization_id, source_id, unit, year, kg_co2e_per_unit, reference)
      select ${other.id}::uuid, ${id}::uuid, 'kg', y, 1, 'Test' from generate_series(2001, 2098) y`)
    // 99 now: two more years don't fit, so neither is saved
    const refused = await setValue(other.admin, id, { year: 1990, otherYears: [{ year: 1991, kgCo2ePerUnit: 1 }] })
    expect(refused.body.error?.code, JSON.stringify(refused.body)).toBe('too_many_values')
    expect((await other.admin.get(`/v1/company/sources/${id}/factors`)).body.values).toHaveLength(99)
  })

  test('Members can only read them', async () => {
    const id = await addSource(admin)
    expect((await setValue(member, id, { year: 2020, otherYears: [{ year: 2021, kgCo2ePerUnit: 1 }] })).status).toBe(403)
  })
})

describe('the closest year wins (own and built-in together)', () => {
  test("the manager's case: own 2017-2021 for the Peninsular grid (built-in 2022-2024)", async () => {
    const other = await createCompany(api, { template: false })
    const { rows } = await api.db.execute<{ id: string }>(sql`
      select id from emission_sources where library_code = ${GRID_SOURCES.peninsular.library} and key = ${GRID_SOURCES.peninsular.key}`)
    const gridId = rows[0]!.id
    expect((await other.admin.post('/v1/company/sources', { sources: [{ sourceId: gridId }] })).status).toBe(200)
    const saved = await other.admin.request('PUT', `/v1/company/sources/${gridId}/factors`, {
      unit: 'kWh',
      ...value({ year: 2017, kgCo2ePerUnit: 0.6 }),
      otherYears: [2018, 2019, 2020, 2021].map((year) => ({ year, kgCo2ePerUnit: Number(`0.${year - 2000}`) })),
    })
    expect(saved.body, JSON.stringify(saved.body)).toEqual({ changed: true, saved: 5 })
    const used = async (year: number) => {
      const { body } = await other.admin.get(`/v1/company/sources?year=${year}`)
      const factor = body.sources.find((source: Source) => source.id === gridId).factors[0]
      return `${factor.origin} ${factor.year}`
    }
    expect(await used(2016)).toBe('company 2017') // was the built-in 2022 factor
    expect(await used(2019)).toBe('company 2019')
    expect(await used(2022)).toBe('my-grid 2022') // was the own 2021 factor
    expect(await used(2025)).toBe('my-grid 2024')
    // An entry stores the factor of that rule
    const entry = await addEntry(other.admin, gridId, 'kWh', 100, '2023-05')
    expect(entry).toMatchObject({ factorOrigin: 'my-grid', factorYear: 2023 })
  })

  test('an own factor still carries on when no built-in factor is closer', async () => {
    const value2019 = await storedFactor(api, diesel.id, 'litres', 2019)
    await setValue(admin, diesel.id, { unit: 'litres', year: 2015, kgCo2ePerUnit: 2.2 })
    // Before 2019 (the first UK year here) the own 2015 is the closest earlier one
    expect(await factorIn(diesel.id, 'litres', 2017)).toMatchObject({ year: 2015, origin: 'company' })
    expect(await factorIn(diesel.id, 'litres', 2019)).toMatchObject({ year: 2019, kgCo2ePerUnit: value2019, origin: 'uk-ghg' })
    for (const { id } of (await factorsOf(diesel.id)).values) await admin.delete(`/v1/company/sources/${diesel.id}/factors/${id}`)
  })
})

describe('suggestions for the next own source', () => {
  test("the categories and units of the company's own sources, archived ones included", async () => {
    const other = await createCompany(api, { template: false })
    const reader = await addMember(api, other, 'member', 'Rita Reader')
    expect((await reader.get('/v1/company/own-sources/names')).body).toEqual({ categories: [], units: [] })
    await addSource(other.admin, { scope: 3, category: 'Bottled gases', unit: 'cylinders' })
    const archived = await addSource(other.admin, { scope: 1, category: 'Refills', unit: 'bags' })
    await addSource(other.admin, { scope: 1, category: 'Refills', unit: 'bags' }) // the same names again: listed once
    expect((await other.admin.delete(`/v1/company/sources/${archived}`)).status).toBe(204)
    expect((await reader.get('/v1/company/own-sources/names')).body).toEqual({
      categories: [
        { scope: 1, category: 'Refills' },
        { scope: 3, category: 'Bottled gases' },
      ],
      units: ['bags', 'cylinders'],
    })
    // Never another company's
    const theirs = (await outsider.get('/v1/company/own-sources/names')).body
    expect(JSON.stringify(theirs)).not.toMatch(/Refills|Bottled gases|cylinders|bags/)
  })
})

describe('the year menu of Emission sources', () => {
  test("reaches back to the company's earliest own factor", async () => {
    const other = await createCompany(api, { template: false })
    expect((await other.admin.get('/v1/company/sources')).body.firstOwnFactorYear).toBeNull()
    await addSource(other.admin, { value: value({ year: 2017 }), otherYears: [{ year: 2015, kgCo2ePerUnit: 2 }] })
    expect((await other.admin.get('/v1/company/sources')).body.firstOwnFactorYear).toBe(2015)
    // Only its own company's
    expect((await outsider.get('/v1/company/sources')).body.firstOwnFactorYear).toBeNull()
  })
})

describe('validation', () => {
  test.each([
    ['a future year', { year: thisYear + 2 }],
    ['a year before 1990', { year: 1989 }],
    ['a negative value', { kgCo2ePerUnit: -1 }],
    ['an impossibly large value', { kgCo2ePerUnit: OWN_FACTOR_LIMITS.maxValue + 1 }],
    ['no reference', { reference: '   ' }],
    ['a reference that is too long', { reference: 'x'.repeat(OWN_FACTOR_LIMITS.referenceLength + 1) }],
  ])('%s is refused', async (_name, changes) => {
    const invalid = { ...value(), ...changes }
    expect((await admin.request('PUT', `/v1/company/sources/${diesel.id}/factors`, { unit: 'litres', ...invalid })).status).toBe(400)
    expect((await admin.post('/v1/company/own-sources', newSource({ value: invalid }))).status).toBe(400)
  })

  test('a new source needs a name, a category, a unit and a real scope', async () => {
    for (const changes of [{ name: ' ' }, { category: '' }, { unit: ' ' }, { scope: 4 }, { name: 'x'.repeat(121) }]) {
      expect((await admin.post('/v1/company/own-sources', newSource(changes))).status, JSON.stringify(changes)).toBe(400)
    }
  })

  test('a factor of 0 is allowed (e.g. certified renewable energy)', async () => {
    const id = await addSource(admin, { value: value({ kgCo2ePerUnit: 0 }) })
    expect((await addEntry(member, id, 'kg', 50, '2024-02')).co2eKg).toBe(0)
  })
})

describe('who can do what', () => {
  test('Members can read factors and history, but change nothing', async () => {
    const id = await addSource(admin)
    const factorId = (await factorsOf(id)).values[0].id
    expect((await member.get(`/v1/company/sources/${id}/factors`)).status).toBe(200)
    expect((await member.get(`/v1/company/sources/${id}/factors/history`)).status).toBe(200)
    expect((await member.post('/v1/company/own-sources', newSource())).status).toBe(403)
    expect((await member.patch(`/v1/company/own-sources/${id}`, { category: 'A', name: 'B' })).status).toBe(403)
    expect((await setValue(member, id, {})).status).toBe(403)
    expect((await member.delete(`/v1/company/sources/${id}/factors/${factorId}`)).status).toBe(403)
    expect((await member.delete(`/v1/company/own-sources/${id}`)).status).toBe(403)
  })

  test('another company never sees or uses them, anywhere', async () => {
    const secret = 'Confidential gas 47'
    const id = await addSource(admin, { name: secret })
    await setValue(admin, diesel.id, { unit: 'litres', year: 2020, kgCo2ePerUnit: 7.77 })
    const factorId = (await factorsOf(id)).values[0].id

    // By id: it doesn't exist for them
    expect((await outsider.get(`/v1/company/sources/${id}/factors`)).status).toBe(404)
    expect((await outsider.get(`/v1/company/sources/${id}/factors/history`)).status).toBe(404)
    expect((await setValue(outsider, id, {})).status).toBe(404)
    expect((await outsider.delete(`/v1/company/sources/${id}/factors/${factorId}`)).status).toBe(404)
    expect((await outsider.patch(`/v1/company/own-sources/${id}`, { category: 'A', name: 'B' })).status).toBe(404)
    expect((await outsider.delete(`/v1/company/own-sources/${id}`)).status).toBe(404)
    expect((await outsider.post('/v1/company/sources', { sources: [{ sourceId: id }] })).body.error.code).toBe('unknown_source')
    const entry = await outsider.post('/v1/emissions/entries', { sourceId: id, unit: 'kg', amount: 1, period: '2024-01' })
    expect(entry.body.error.code).toBe('source_not_tracked')

    // In lists and searches
    expect((await outsider.get('/v1/emission-sources?q=confidential')).body).toMatchObject({ items: [], total: 0 })
    const categories = (await outsider.get('/v1/emission-sources/categories')).body.categories
    expect(categories.some((c: { category: string }) => c.category === 'Process gases')).toBe(false)
    expect((await outsider.get('/v1/company/own-sources/archived')).body.sources).toEqual([])

    // In an import: the message is the same as for a name nobody has
    const messages = []
    for (const source of [secret, `Process gases · ${secret}`, 'Nobody has this 47']) {
      const { body } = await outsider.post('/v1/emissions/imports/check', {
        rows: [{ row: 2, month: '2024-01', source, amount: 1, unit: 'kg' }],
      })
      messages.push(body.rows[0].problems[0].message.replace(`"${source}"`, '"..."'))
    }
    expect(new Set(messages).size).toBe(1)

    // Their diesel keeps the built-in factor; they can use the same name for their own source
    const theirs = await sourceIn(outsider, diesel.id, 2020)
    expect(theirs!.factors.every((factor) => factor.origin === 'uk-ghg' && factor.kgCo2ePerUnit !== 7.77)).toBe(true)
    expect((await outsider.get(`/v1/company/sources/${diesel.id}/factors`)).body.values).toEqual([])
    expect((await outsider.get(`/v1/company/sources/${diesel.id}/factors/history`)).body.items).toEqual([])
    const ownValue = (await factorsOf(diesel.id)).values.find((row: { year: number }) => row.year === 2020)
    expect((await outsider.delete(`/v1/company/sources/${diesel.id}/factors/${ownValue.id}`)).status).toBe(404)
    await addSource(outsider, { name: secret })
  })
})

describe('history', () => {
  test('says who did what, newest first, in pages', async () => {
    const id = await addSource(admin, { name: 'History gas' })
    await setValue(manager, id, { kgCo2ePerUnit: 2, reference: 'New certificate' })
    await admin.patch(`/v1/company/own-sources/${id}`, { category: 'Process gases', name: 'History gas 2' })
    const history = (await member.get(`/v1/company/sources/${id}/factors/history`)).body
    expect(history.nextCursor).toBeNull()
    expect(history.items.map((item: { action: string }) => item.action)).toEqual([
      'source_renamed',
      'factor_changed',
      'factor_added',
      'source_added',
    ])
    expect(history.items[1]).toMatchObject({
      actor: { id: manager.id, name: 'Mia Manager' },
      details: {
        unit: 'kg',
        year: 2024,
        from: { kgCo2ePerUnit: 1.5, reference: 'Supplier certificate', notes: null },
        to: { kgCo2ePerUnit: 2, reference: 'New certificate', notes: null },
      },
    })

    for (let i = 0; i < 25; i++) await setValue(admin, id, { kgCo2ePerUnit: 10 + i })
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const { body }: { body: any } = await member.get(`/v1/company/sources/${id}/factors/history${cursor ? `?cursor=${cursor}` : ''}`)
      expect(body.items.length).toBeLessThanOrEqual(20)
      seen.push(...body.items.map((item: { id: string }) => item.id))
      cursor = body.nextCursor
    } while (cursor)
    expect(seen).toHaveLength(29)
    expect(new Set(seen).size).toBe(29)
    expect((await member.get(`/v1/company/sources/${id}/factors/history?cursor=abc`)).status).toBe(400)
  })
})

describe('entries and imports', () => {
  test('an entry keeps the factor and reference it was calculated with', async () => {
    const id = await addSource(admin, { name: 'Snapshot gas', value: value({ kgCo2ePerUnit: 2, reference: 'First lab report' }) })
    const entry = await addEntry(member, id, 'kg', 10, '2024-06')
    expect(entry).toMatchObject({ co2eKg: 20, factorYear: 2024, factorOrigin: 'company', scope: 1 })

    await setValue(admin, id, { kgCo2ePerUnit: 5, reference: 'Second lab report' })
    const detail = () => member.get(`/v1/emissions/entries/${entry.id}`)
    expect((await detail()).body).toMatchObject({ co2eKg: 20, kgCo2ePerUnit: 2, factorReference: 'First lab report' })
    // A new amount keeps its factor; a new month uses the factor that applies now
    await member.patch(`/v1/emissions/entries/${entry.id}`, { amount: 20 })
    expect((await detail()).body).toMatchObject({ co2eKg: 40, kgCo2ePerUnit: 2, factorReference: 'First lab report' })
    await member.patch(`/v1/emissions/entries/${entry.id}`, { period: '2024-07' })
    expect((await detail()).body).toMatchObject({ co2eKg: 100, kgCo2ePerUnit: 5, factorReference: 'Second lab report' })
  })

  test('an entry moved to a year without an own factor uses the built-in one again', async () => {
    const petrol = (await admin.get('/v1/company/sources?year=2025')).body.sources.find(
      (s: Source) => s.category === 'Fuels' && s.id !== diesel.id && s.factors.some((f) => f.unit === 'litres'),
    )
    await setValue(admin, petrol.id, { unit: 'litres', year: 2024, kgCo2ePerUnit: 9 })
    const entry = await addEntry(member, petrol.id, 'litres', 2, '2024-03')
    expect(entry).toMatchObject({ co2eKg: 18, factorOrigin: 'company' })
    const moved = await member.patch(`/v1/emissions/entries/${entry.id}`, { period: '2023-03' })
    expect(moved.body).toMatchObject({ factorOrigin: 'uk-ghg', factorYear: 2023 })
    expect((await member.get(`/v1/emissions/entries/${entry.id}`)).body.factorReference).toBeNull()
  })

  test('an import uses own sources and factors, and stores where they came from', async () => {
    const id = await addSource(admin, { name: 'Import gas', value: value({ kgCo2ePerUnit: 3, reference: 'Lab 12' }) })
    const rows = [{ row: 2, month: '2025-02', source: 'process gases > import GAS', amount: 4, unit: 'KG' }]
    const checked = (await member.post('/v1/emissions/imports/check', { rows })).body.rows[0]
    expect(checked).toMatchObject({ problems: [], entry: { co2eKg: 12, source: { id } } })
    const imported = await member.post('/v1/emissions/imports', { fileName: 'gas.csv', rows, skipInvalid: false, expectedEntries: 1 })
    expect(imported.status, JSON.stringify(imported.body)).toBe(201)
    const { body } = await member.get(`/v1/emissions/entries?sourceId=${id}`)
    expect(body.items).toMatchObject([{ co2eKg: 12, factorOrigin: 'company', factorYear: 2024 }])
    expect((await member.get(`/v1/emissions/entries/${body.items[0].id}`)).body.factorReference).toBe('Lab 12')

    // Archived: not offered any more, but the person is told it exists
    await admin.delete(`/v1/company/sources/${id}`)
    const after = (await member.post('/v1/emissions/imports/check', { rows: [{ ...rows[0], source: 'Import gas' }] })).body.rows[0]
    expect(after.problems[0].message).toMatch(/is not one of your company's sources yet/)
  })

  test('two sources with the same name are a problem, never a silent choice', async () => {
    // Can't be made through the API; a new library year could bring a name an own source already has
    const id = await addSource(admin, { name: 'Will clash' })
    await api.db.execute(sql`update emission_sources set category = ${diesel.category}, name = ${diesel.name} where id = ${id}`)
    const { body } = await member.post('/v1/emissions/imports/check', {
      rows: [{ row: 2, month: '2024-01', source: `${diesel.category} · ${diesel.name}`, amount: 1, unit: 'kg' }],
    })
    expect(body.rows[0].entry).toBeNull()
    expect(body.rows[0].problems[0]).toMatchObject({
      column: 'source',
      message: expect.stringMatching(/matches 2 of your sources with the same name/),
    })
    await admin.delete(`/v1/company/own-sources/${id}`)
  })

  test('the dashboard counts own sources', async () => {
    const other = await createCompany(api, { template: false })
    const id = await addSource(other.admin, { scope: 3 })
    await addEntry(other.admin, id, 'kg', 100, '2024-04')
    const { body } = await other.admin.get('/v1/emissions/summary?year=2024')
    expect(body.byScope).toEqual({ 1: 0, 2: 0, 3: 150 })
  })
})

describe('limits', () => {
  test('a source has at most 100 own factors, a company at most 300 own sources', async () => {
    const other = await createCompany(api, { template: false })
    const id = await addSource(other.admin, { value: value({ year: 2000 }) })
    await api.db.execute(sql`
      insert into company_factors (organization_id, source_id, unit, year, kg_co2e_per_unit, reference)
      select ${other.id}::uuid, ${id}::uuid, 'kg', y, 1, 'Test' from generate_series(2001, 2099) y where y <> 2025`)
    // 99 now: one more fits, then no new ones, but existing ones can still change
    expect((await setValue(other.admin, id, { year: 2025 })).status).toBe(200)
    expect((await setValue(other.admin, id, { year: 1999 })).body.error.code).toBe('too_many_values')
    expect((await setValue(other.admin, id, { year: 2000, kgCo2ePerUnit: 8 })).body).toEqual({ changed: true, saved: 1 })

    await api.db.execute(sql`
      insert into emission_sources (organization_id, key, scope, category, path, name, sort_order)
      select ${other.id}::uuid, 'k' || n, 1, 'Many', array['x'], 'Source ' || n, 1000000 from generate_series(1, 299) n`)
    const tooMany = await other.admin.post('/v1/company/own-sources', newSource())
    expect(tooMany.body.error.code).toBe('too_many_own_sources')
  })
})

test('deleting a company deletes its own sources, factors, entries and history', async () => {
  const other = await createCompany(api)
  const id = await addSource(other.admin)
  await addEntry(other.admin, id, 'kg', 5, '2024-01')
  const deleted = await other.admin.post('/auth/organization/delete', { organizationId: other.id })
  expect(deleted.status, JSON.stringify(deleted.body)).toBe(200)
  const { rows } = await api.db.execute(sql`
    select (select count(*)::int from emission_sources where organization_id = ${other.id}) as sources,
           (select count(*)::int from company_factors where organization_id = ${other.id}) as factors,
           (select count(*)::int from company_factor_events where organization_id = ${other.id}) as events,
           (select count(*)::int from emission_entries where organization_id = ${other.id}) as entries`)
  expect(rows).toEqual([{ sources: 0, factors: 0, events: 0, entries: 0 }])
})
