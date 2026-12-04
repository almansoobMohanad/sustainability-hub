import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { eq, sql } from '@hub/db'
import { aiGrants, aiUsage } from '@hub/db/schema'
import { IFRS_SECTIONS, askedQuestions, reportSections, type IfrsAnswers } from '@hub/shared/ifrs'
import type { AiConfig } from '../src/ai/config'
import type { Draft, Fact } from '../src/ai/draft'
import { createKeyVault } from '../src/ai/key-vault'
import { findModel } from '../src/ai/models'
import type { CallAi } from '../src/ai/types'
import { emissionFacts, type IfrsFigures } from '../src/reports/ifrs-figures'
import { TONNES_CO2E, amountText } from '../src/summaries/facts'
import { addMember, createCompany, createTestApi, storedFactor, useAiTablesAlone, type Person, type TestCompany } from './support/test-api'

/*
  "Draft with AI" in IFRS reports (with a fake provider): the greenhouse gas
  figures of a financial year (verified entries, location-based Scope 2), a
  clean draft becoming the text of an empty section, drafts that wait beside a
  person's text, highlights to tick, "Change with AI", changed figures, and
  who may do what.
*/

const provider = vi.fn<CallAi>()
const ai: AiConfig = {
  call: provider,
  hub: { model: findModel('openai', 'gpt-6-luna')!, apiKey: 'hub-key-nobody-may-see' },
  vault: createKeyVault(randomBytes(32)),
  allowUntested: true,
}
useAiTablesAlone()
const api = createTestApi({ ai })

const USAGE = { inputTokens: 1_000, outputTokens: 100 }
const YEAR = 2025
const REPORTS = '/v1/reports/ifrs'
const section = (id: string, year = YEAR) => `${REPORTS}/${year}/sections/${id}`

type Sent = { task: string; facts: Fact[]; current_text?: Draft['paragraphs']; change_request?: string }
const sent = (call = 0) => JSON.parse(provider.mock.calls[call]![1].input) as Sent
const answer = (draft: unknown) => provider.mockResolvedValueOnce({ json: draft, usage: USAGE })

/** A plain draft from what it was sent: the total when there is one, else the financial year */
function plainDraft(facts: Fact[]): Draft {
  return facts.some((fact) => fact.id === 'F1')
    ? { paragraphs: [{ text: 'Our total emissions were {{F1}}.', sources: ['F1'] }], missing: [] }
    : { paragraphs: [{ text: 'We describe how this works at our company.', sources: ['P1'] }], missing: [] }
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  provider.mockReset()
  provider.mockImplementation(async (_connection, request) => ({ json: plainDraft(JSON.parse(request.input).facts), usage: USAGE }))
  // The AI limits have their own tests
  await api.db.execute(sql`update ai_usage set created_at = created_at - interval '2 months'`)
})
afterEach(() => void vi.restoreAllMocks())

/** A company that verifies entries automatically, our AI on, and an IFRS S2 report for YEAR */
async function company({ aiOn = true, yearEnd = 12, setup = {} }: { aiOn?: boolean; yearEnd?: number; setup?: object } = {}) {
  const created = await createCompany(api)
  expect((await created.admin.patch('/v1/company/settings', { requireVerification: false })).status).toBe(200)
  if (aiOn) {
    expect((await created.admin.patch('/v1/ai/settings', { mode: 'hub', agreed: true })).status).toBe(200)
    await api.db.insert(aiGrants).values({ organizationId: created.id, monthlyAllowance: 10_000_000 })
  }
  const report = await created.admin.post(REPORTS, {
    year: YEAR,
    financialYearEndMonth: yearEnd,
    type: 's2',
    nsrfGroup: 'voluntary',
    firstReport: false,
    reliefs: [],
    ...setup,
  })
  expect(report.status, JSON.stringify(report.body)).toBe(201)
  return created
}

async function sourceOf({ admin }: TestCompany, test: (source: { name: string; category: string }) => boolean) {
  const { body } = await admin.get(`/v1/company/sources?year=${YEAR}`)
  const source = body.sources.find(test)
  if (!source) throw new Error('No such source')
  return source.id as string
}
const diesel = (owner: TestCompany) =>
  sourceOf(owner, (source) => source.category === 'Fuels' && /Diesel \(average biofuel/.test(source.name))
const electricity = (owner: TestCompany) => sourceOf(owner, (source) => source.category === 'UK electricity')

async function add(owner: TestCompany, sourceId: string, period: string, amount: number, unit: string) {
  const added = await owner.admin.post('/v1/emissions/entries', { sourceId, unit, amount, period })
  expect(added.status, JSON.stringify(added.body)).toBe(201)
  return added.body as { id: string; co2eKg: number; status: string }
}

const read = async (person: Person, year = YEAR) => {
  const response = await person.get(`${REPORTS}/${year}`)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}
const sectionIn = (report: { sections: { id: string }[] }, id: string) => report.sections.find((one) => one.id === id) as any
const giveAnswers = async (person: Person, answers: IfrsAnswers) => {
  const saved = await person.patch(`${REPORTS}/${YEAR}/answers`, { answers })
  expect(saved.status, JSON.stringify(saved.body)).toBe(200)
}
const oversight = (person: Person) => giveAnswers(person, { 'governance.oversight_body': { value: 'The board’s audit committee' } })
const historyParts = async (person: Person) =>
  ((await person.get(`${REPORTS}/${YEAR}/history`)).body.items as { changed: string[] }[]).flatMap((item) => item.changed)

/** Every question of the section a report of `type` asks, answered with "doesn't apply" (so it can be approved) */
async function answerAll(person: Person, sectionId: string) {
  const definition = IFRS_SECTIONS.find((one) => one.id === sectionId)!
  const setup = { type: 's2' as const, nsrfGroup: 'voluntary' as const, firstReport: false, reliefs: [] }
  const answers: IfrsAnswers = {}
  for (const question of askedQuestions(definition, { setup, answers: {} })) {
    if (!question.optional) answers[`${sectionId}.${question.key}`] = { notApplicable: 'We have no such arrangement' }
  }
  await giveAnswers(person, answers)
}

const tonnes = (kg: number, digits: number) => `${amountText(kg / 1000, digits, 'en')} ${TONNES_CO2E.en}`
const valuesOf = (facts: Fact[]) => Object.fromEntries(facts.map((fact) => [fact.id, fact.value]))

describe('the figures of the financial year', () => {
  test('verified entries of the financial year only, Scope 2 location-based, own sources shown apart', async () => {
    // Financial years end in June: 2025 = 1 July 2024 to 30 June 2025
    const owner = await company({ yearEnd: 6 })
    const dieselId = await diesel(owner)
    const gridId = await electricity(owner)
    const before = await add(owner, dieselId, '2024-06', 1_000, 'litres')
    const july = await add(owner, dieselId, '2024-07', 10_000, 'litres')
    const june = await add(owner, dieselId, '2025-06', 5_000, 'litres')
    await add(owner, dieselId, '2025-07', 99_999, 'litres') // the next financial year

    // Grid electricity on the supplier's own factor: counted again with the grid's built-in one
    const own = await owner.admin.request('PUT', `/v1/company/sources/${gridId}/factors`, {
      unit: 'kWh',
      year: 2025,
      kgCo2ePerUnit: 0.5,
      reference: 'Supplier certificate',
    })
    expect(own.status, JSON.stringify(own.body)).toBe(200)
    const grid = await add(owner, gridId, '2025-01', 100_000, 'kWh')
    expect(grid.co2eKg).toBeCloseTo(50_000)
    const builtIn = (await storedFactor(api, gridId, 'kWh', 2025))!

    // A Scope 2 source the company defined itself: counted as recorded, shown apart
    const steam = await owner.admin.post('/v1/company/own-sources', {
      scope: 2,
      category: 'Purchased steam',
      name: 'Site steam',
      unit: 'kWh',
      value: { year: 2024, kgCo2ePerUnit: 0.2, reference: 'Supplier invoice' },
    })
    expect(steam.status, JSON.stringify(steam.body)).toBe(201)
    await add(owner, steam.body.id, '2025-03', 10_000, 'kWh')

    // Pending entries are only counted
    expect((await owner.admin.patch('/v1/company/settings', { requireVerification: true })).status).toBe(200)
    expect((await add(owner, dieselId, '2025-02', 7_777, 'litres')).status).toBe('pending')

    const { figures } = await read(owner.admin)
    expect([figures.verified, figures.pending]).toEqual([4, 1])
    const scope1 = july.co2eKg + june.co2eKg
    const scope2 = 100_000 * builtIn + 2_000
    expect(valuesOf(figures.facts)).toEqual({
      P2: 'July 2024, January 2025, March 2025 and June 2025',
      F1: tonnes(scope1 + scope2, 1),
      F2: tonnes(scope1, 1),
      F3: tonnes(scope2, 1),
      F5: tonnes(52_000, 1),
      F6: tonnes(2_000, 1),
      P3: '1 July 2023 to 30 June 2024',
      F7: tonnes(before.co2eKg, 1),
      F8: tonnes(before.co2eKg, 1),
    })
    expect(figures.facts.find((fact: Fact) => fact.id === 'F1').label).toMatch(/Scopes 1 and 2/)
    expect(figures.facts.find((fact: Fact) => fact.id === 'F3').label).toMatch(/location-based/)
  })

  test('a report with the Scope 3 relief leaves Scope 3 out of the figures and the total', async () => {
    const owner = await company({ setup: { reliefs: [{ relief: 'no_scope_3', reason: 'First years of reporting' }] } })
    const scope1 = await add(owner, await diesel(owner), '2025-03', 10_000, 'litres')
    const { body } = await owner.admin.get(`/v1/company/sources?year=${YEAR}`)
    const scope3 = body.sources.find((source: { scope: number }) => source.scope === 3)
    await add(owner, scope3.id, '2025-03', 1_000, scope3.defaultUnit)
    const values = valuesOf((await read(owner.admin)).figures.facts)
    expect(values).toMatchObject({ F1: tonnes(scope1.co2eKg, 1), F2: tonnes(scope1.co2eKg, 1), N1: expect.any(String) })
    expect(values.F4).toBeUndefined()
  })

  test('reliefs: no Scope 3, no comparatives; small totals get 3 decimals', () => {
    const figures: IfrsFigures = {
      start: '2025-01-01',
      end: '2025-12-31',
      months: ['2025-01', '2025-02'],
      counts: { verified: 3, pending: 0 },
      current: { scopeKg: { 1: 1_000, 2: 2_000, 3: 4_000 }, scope2RecordedKg: 2_000, scope2OwnSourcesKg: 0 },
      previous: { start: '2024-01-01', end: '2024-12-31', totals: { scopeKg: { 3: 9_000 }, scope2RecordedKg: 0, scope2OwnSourcesKg: 0 } },
    }
    expect(valuesOf(emissionFacts(figures, { scope3: true, comparatives: true }))).toEqual({
      P2: 'January 2025 to February 2025',
      F1: tonnes(7_000, 3),
      F2: tonnes(1_000, 3),
      F3: tonnes(2_000, 3),
      F4: tonnes(4_000, 3),
      P3: '1 January 2024 to 31 December 2024',
      F7: tonnes(9_000, 3),
      F10: tonnes(9_000, 3),
    })
    const relieved = emissionFacts(figures, { scope3: false, comparatives: false })
    expect(valuesOf(relieved)).toEqual({
      P2: 'January 2025 to February 2025',
      F1: tonnes(3_000, 3),
      F2: tonnes(1_000, 3),
      F3: tonnes(2_000, 3),
      N1: expect.stringMatching(/relief for Scope 3/),
      N2: expect.stringMatching(/relief for comparative/),
    })
    expect(relieved.find((fact) => fact.id === 'F1')!.label).toMatch(/\(Scopes 1 and 2\)/)
    expect(emissionFacts({ ...figures, current: null }, { scope3: true, comparatives: true })).toEqual([])
  })
})

describe('drafting a section', () => {
  test('an empty section gets a clean draft as its text; exactly the preview’s facts are sent, without names', async () => {
    const owner = await company()
    await oversight(owner.admin)
    const { facts } = (await owner.admin.get(`${section('governance')}/draft/preview`)).body
    expect(valuesOf(facts)).toEqual({ P1: '1 January 2025 to 31 December 2025', A1: 'The board’s audit committee' })

    const drafted = await owner.admin.post(`${section('governance')}/draft`, {})
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200)
    expect(drafted.body.aiProvider).toBe('openai')
    expect(sectionIn(drafted.body, 'governance')).toMatchObject({
      text: 'We describe how this works at our company.',
      textVersion: 1,
      aiDraft: { waiting: false, revision: false, highlights: [], draftedBy: { id: owner.admin.id }, model: expect.any(String) },
    })
    expect(sent().facts).toEqual(facts)
    expect(sent().task).toMatch(/"Governance"/)
    const me = (await owner.admin.get('/v1/me')).body
    const { system, input } = provider.mock.calls[0]![1]
    for (const name of [me.user.name, me.user.email, me.companies[0].name, owner.id, owner.admin.id]) {
      expect(system + input).not.toContain(name)
    }
    expect(await historyParts(owner.admin)).toContain('governance:ai_text')
  })

  test('needs an answer; the greenhouse gas section can be drafted from verified entries alone', async () => {
    const owner = await company()
    const none = await owner.admin.post(`${section('governance')}/draft`, {})
    expect([none.status, none.body.error.code]).toEqual([409, 'nothing_to_draft'])
    const noEntries = await owner.admin.post(`${section('emissions')}/draft`, {})
    expect([noEntries.status, noEntries.body.error.code]).toEqual([409, 'nothing_to_draft'])
    expect(provider).not.toHaveBeenCalled()

    const entry = await add(owner, await diesel(owner), '2025-03', 10_000, 'litres')
    const drafted = await owner.admin.post(`${section('emissions')}/draft`, {})
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200)
    expect(sectionIn(drafted.body, 'emissions').text).toBe(`Our total emissions were ${tonnes(entry.co2eKg, 1)}.`)
    expect(sent().task).toMatch(/location-based/)
  })

  test('a draft with highlights waits, even for an empty section; "Use this" needs every highlight ticked', async () => {
    const owner = await company()
    await oversight(owner.admin)
    answer({ paragraphs: [{ text: 'The audit committee oversees climate matters.', sources: [] }], missing: ['How often it meets'] })
    const drafted = await owner.admin.post(`${section('governance')}/draft`, {})
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200)
    const waiting = sectionIn(drafted.body, 'governance')
    expect(waiting).toMatchObject({ text: '', textVersion: 0, aiDraft: { waiting: true, missing: ['How often it meets'] } })
    expect(waiting.aiDraft.highlights).toEqual([expect.objectContaining({ code: 'no_source', paragraph: 0 })])

    const unticked = await owner.admin.post(`${section('governance')}/draft/use`, { textVersion: 0, confirmed: [] })
    expect([unticked.status, unticked.body.error.code]).toEqual([409, 'not_confirmed'])
    const keys = waiting.aiDraft.highlights.map((highlight: { key: string }) => highlight.key)
    const used = await owner.admin.post(`${section('governance')}/draft/use`, { textVersion: 0, confirmed: keys })
    expect(used.status, JSON.stringify(used.body)).toBe(200)
    expect(sectionIn(used.body, 'governance')).toMatchObject({
      text: 'The audit committee oversees climate matters.',
      textVersion: 1,
      aiDraft: { waiting: false, highlights: [] },
    })
    expect(await historyParts(owner.admin)).toEqual(expect.arrayContaining(['governance:ai_draft', 'governance:ai_used']))
  })

  test('a person’s text is never replaced by itself: the draft waits, "Keep mine" drops it', async () => {
    const owner = await company()
    await answerAll(owner.admin, 'governance')
    expect((await owner.admin.put(`${section('governance')}/text`, { text: 'My own words.', textVersion: 0 })).status).toBe(200)
    const drafted = await owner.admin.post(`${section('governance')}/draft`, {})
    expect(sectionIn(drafted.body, 'governance')).toMatchObject({ text: 'My own words.', textVersion: 1, aiDraft: { waiting: true } })

    const again = await owner.admin.post(`${section('governance')}/draft`, {})
    expect([again.status, again.body.error.code]).toEqual([409, 'draft_waiting'])
    expect(provider).toHaveBeenCalledTimes(1) // refused before asking (and paying for) the AI
    const { version } = sectionIn(drafted.body, 'governance')
    const approving = await owner.admin.post(`${section('governance')}/approve`, { version })
    expect(approving.status).toBe(400)
    expect(approving.body.error.message).toMatch(/AI draft/)

    const kept = await owner.admin.post(`${section('governance')}/draft/decline`)
    expect(kept.status, JSON.stringify(kept.body)).toBe(200)
    expect(sectionIn(kept.body, 'governance')).toMatchObject({ text: 'My own words.', textVersion: 1, aiDraft: null })
    expect(await historyParts(owner.admin)).toContain('governance:ai_declined')
    const nothing = await owner.admin.post(`${section('governance')}/draft/decline`)
    expect([nothing.status, nothing.body.error.code]).toEqual([409, 'no_draft'])
  })

  test('"Use this" only on top of the text the person saw', async () => {
    const owner = await company()
    await oversight(owner.admin)
    await owner.admin.put(`${section('governance')}/text`, { text: 'First.', textVersion: 0 })
    await owner.admin.post(`${section('governance')}/draft`, {})
    expect((await owner.admin.put(`${section('governance')}/text`, { text: 'Second.', textVersion: 1 })).status).toBe(200)
    const stale = await owner.admin.post(`${section('governance')}/draft/use`, { textVersion: 1, confirmed: [] })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: 'section_changed' }, current: { text: 'Second.', textVersion: 2 } })
    expect(sectionIn(await read(owner.admin), 'governance').text).toBe('Second.')
  })

  test('a draft that breaks the rules isn’t saved, and our AI doesn’t charge the company for it', async () => {
    const owner = await company()
    await oversight(owner.admin)
    answer({ paragraphs: [{ text: 'Made up.', sources: ['X9'] }], missing: [] })
    const refused = await owner.admin.post(`${section('governance')}/draft`, {})
    expect([refused.status, refused.body.error.code]).toEqual([502, 'ai_rejected'])
    answer({ paragraphs: [{ text: 'We fully comply with IFRS S2.', sources: ['A1'] }], missing: [] })
    expect((await owner.admin.post(`${section('governance')}/draft`, {})).status).toBe(502)
    expect(sectionIn(await read(owner.admin), 'governance')).toMatchObject({ text: '', textVersion: 0, aiDraft: null })
    const usage = await api.db.select().from(aiUsage).where(eq(aiUsage.organizationId, owner.id))
    expect(usage.map((row) => [row.status, row.error, row.charged])).toEqual([
      ['failed', 'rejected', 0],
      ['failed', 'rejected', 0],
    ])
  })

  test('"Change with AI" sends the text and the request, waits, and keeps the earlier missing list', async () => {
    const owner = await company()
    await oversight(owner.admin)
    const empty = await owner.admin.post(`${section('governance')}/draft`, { request: 'Make it shorter' })
    expect([empty.status, empty.body.error.code]).toEqual([400, 'no_text'])

    answer({ paragraphs: [{ text: 'The audit committee oversees it.', sources: ['A1'] }], missing: ['How often it meets'] })
    await owner.admin.post(`${section('governance')}/draft`, {})
    const tooLong = await owner.admin.post(`${section('governance')}/draft`, { request: 'x'.repeat(301) })
    expect(tooLong.status).toBe(400)

    answer({ paragraphs: [{ text: 'The audit committee oversees it.', sources: ['T1'] }], missing: ['Something it refused'] })
    const changed = await owner.admin.post(`${section('governance')}/draft`, { request: 'Make it shorter' })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(sectionIn(changed.body, 'governance').aiDraft).toMatchObject({ waiting: true, revision: true, missing: ['How often it meets'] })
    const request = sent(1)
    expect(request.change_request).toBe('Make it shorter')
    expect(request.current_text).toEqual([{ text: 'The audit committee oversees it.', sources: ['T1'] }])
    expect(request.facts.find((fact) => fact.id === 'T1')!.value).toBe('The audit committee oversees it.')
  })
})

describe('changed figures', () => {
  test('send an approved greenhouse gas section back to Check again; approving again takes the new figures', async () => {
    const owner = await company()
    const dieselId = await diesel(owner)
    await add(owner, dieselId, '2025-03', 10_000, 'litres')
    await answerAll(owner.admin, 'emissions')
    await owner.admin.post(`${section('emissions')}/draft`, {})
    let emissions = sectionIn(await read(owner.admin), 'emissions')
    expect(emissions.figuresChanged).toEqual([])
    const approved = await owner.admin.post(`${section('emissions')}/approve`, { version: emissions.version })
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)

    await add(owner, dieselId, '2025-04', 5_000, 'litres')
    emissions = sectionIn(await read(owner.admin), 'emissions')
    expect(emissions.needsCheck).toBe(true)
    expect(emissions.figuresChanged).toEqual(expect.arrayContaining([expect.stringMatching(/^Total emissions/)]))

    const again = await owner.admin.post(`${section('emissions')}/approve`, { version: emissions.version })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    emissions = sectionIn(await read(owner.admin), 'emissions')
    expect([emissions.needsCheck, emissions.figuresChanged]).toEqual([false, []])
  })

  test('are shown for a text that isn’t approved yet, without making it Check again', async () => {
    const owner = await company()
    const dieselId = await diesel(owner)
    await add(owner, dieselId, '2025-03', 10_000, 'litres')
    await owner.admin.post(`${section('emissions')}/draft`, {})
    await add(owner, dieselId, '2025-04', 5_000, 'litres')
    const emissions = sectionIn(await read(owner.admin), 'emissions')
    expect([emissions.needsCheck, emissions.figuresChanged.length > 0]).toEqual([false, true])
  })
})

describe('who can draft', () => {
  test('Managers can; Members get 403; another company 404; AI off 409; sections the report doesn’t have 400', async () => {
    const owner = await company()
    await oversight(owner.admin)
    const manager = await addMember(api, owner, 'manager', 'Mia Manager')
    const member = await addMember(api, owner, 'member', 'Max Member')
    expect((await manager.post(`${section('governance')}/draft`, {})).status).toBe(200)
    for (const response of [
      await member.post(`${section('governance')}/draft`, {}),
      await member.post(`${section('governance')}/draft/use`, { textVersion: 0, confirmed: [] }),
      await member.post(`${section('governance')}/draft/decline`),
      await member.get(`${section('governance')}/draft/preview`),
    ]) {
      expect(response.status).toBe(403)
    }

    // A company without a report for the year can't reach this one's
    const other = await createCompany(api)
    for (const path of [`${section('governance')}/draft`, `${section('governance')}/draft/decline`]) {
      expect((await other.admin.post(path, {})).status).toBe(404)
    }
    expect((await other.admin.post(`${section('governance')}/draft/use`, { textVersion: 0, confirmed: [] })).status).toBe(404)
    expect((await other.admin.get(`${section('governance')}/draft/preview`)).status).toBe(404)

    const off = await company({ aiOn: false })
    await oversight(off.admin)
    const refused = await off.admin.post(`${section('governance')}/draft`, {})
    expect([refused.status, refused.body.error.code]).toEqual([409, 'ai_off'])
    expect((await read(off.admin)).aiProvider).toBeNull()

    const starter = await company({ setup: { type: 'starter' } })
    const missing = IFRS_SECTIONS.find((one) => !reportSections('starter').includes(one))!
    expect((await starter.admin.post(`${section(missing.id)}/draft`, {})).status).toBe(400)
    expect((await starter.admin.get(`${section(missing.id)}/draft/preview`)).status).toBe(400)
    expect((await starter.admin.post(`${section('nope')}/draft`, {})).status).toBe(400)
  })
})
