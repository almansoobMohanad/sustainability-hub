import { beforeAll, describe, expect, test } from 'vitest'
import { addMember, createCompany, createTestApi, type Person, type TestCompany } from './support/test-api'

/*
  IFRS S1 and S2 reports: who may see and change them, starting a report
  (financial years, the company's year end, reliefs), answers, section texts,
  owners, approvals, settings changes and the history. The question list and
  its rules: @hub/shared/ifrs (unit tested there).
*/

const api = createTestApi()
const BASE = '/v1/reports/ifrs'
const thisYear = new Date().getFullYear()

let company: TestCompany
let admin: Person
let manager: Person
let member: Person

beforeAll(async () => {
  company = await createCompany(api, { template: false })
  admin = company.admin
  manager = await addMember(api, company, 'manager', 'Mia Manager')
  member = await addMember(api, company, 'member', 'Max Member')
  // A calendar-year company with an IFRS S2 report for last year
  const created = await start(admin, { year: thisYear - 1, financialYearEndMonth: 12 })
  expect(created.status, JSON.stringify(created.body)).toBe(201)
})

const setup = { type: 's2', nsrfGroup: 'voluntary', firstReport: true, reliefs: [] as { relief: string; reason: string }[] }
const start = (person: Person, body: Record<string, unknown>) => person.post(BASE, { ...setup, ...body })
const read = async (person: Person, year = thisYear - 1) => {
  const response = await person.get(`${BASE}/${year}`)
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  return response.body
}
const answer = (person: Person, answers: Record<string, unknown>, year = thisYear - 1) =>
  person.patch(`${BASE}/${year}/answers`, { answers })
const write = (person: Person, section: string, text: string, textVersion: number, year = thisYear - 1) =>
  person.put(`${BASE}/${year}/sections/${section}/text`, { text, textVersion })
const approve = (person: Person, section: string, version: number, year = thisYear - 1) =>
  person.post(`${BASE}/${year}/sections/${section}/approve`, { version })
const sectionOf = async (section: string, year = thisYear - 1) =>
  (await read(admin, year)).sections.find((one: { id: string }) => one.id === section)

describe('who can see it', () => {
  test('Admins and Managers can; Members get 403 on every endpoint', async () => {
    expect((await admin.get(BASE)).status).toBe(200)
    expect((await manager.get(BASE)).status).toBe(200)
    expect((await manager.get(`${BASE}/${thisYear - 1}`)).status).toBe(200)
    for (const response of [
      await member.get(BASE),
      await start(member, { year: thisYear }),
      await member.get(`${BASE}/${thisYear - 1}`),
      await answer(member, { 'about.entity_name': { value: 'X' } }),
      await write(member, 'governance', 'Text', 0),
      await member.get(`${BASE}/${thisYear - 1}/history`),
      await member.delete(`${BASE}/${thisYear - 1}`),
    ]) {
      expect(response.status).toBe(403)
    }
  })

  test("another company sees none of this company's reports", async () => {
    const other = await createCompany(api, { template: false })
    expect((await other.admin.get(BASE)).body).toEqual({ financialYearEndMonth: null, items: [] })
    expect((await other.admin.get(`${BASE}/${thisYear - 1}`)).status).toBe(404)
    expect((await answer(other.admin, { 'about.entity_name': { value: 'Stolen' } })).status).toBe(404)
    expect((await write(other.admin, 'governance', 'Stolen', 0)).status).toBe(404)
    expect((await other.admin.delete(`${BASE}/${thisYear - 1}`)).status).toBe(404)
  })
})

describe('starting a report', () => {
  test('the first report sets the company’s financial year end; later ones use it', async () => {
    const fresh = await createCompany(api, { template: false })
    const refused = await start(fresh.admin, { year: thisYear - 1 })
    expect(refused.status).toBe(400)
    expect(refused.body.error.message).toMatch(/month your financial year ends/)

    expect((await start(fresh.admin, { year: thisYear - 1, financialYearEndMonth: 6 })).status).toBe(201)
    expect((await fresh.admin.get('/v1/company/settings')).body.financialYearEndMonth).toBe(6)
    const report = await read(fresh.admin, thisYear - 1)
    expect(report).toMatchObject({
      periodStart: `${thisYear - 2}-07-01`,
      periodEnd: `${thisYear - 1}-06-30`,
      type: 's2',
      answers: {},
      sections: [],
      listVersion: '2026.1',
    })

    // Another month than the company's is refused; leaving it out uses the company's
    expect((await start(fresh.admin, { year: thisYear - 2, financialYearEndMonth: 3 })).status).toBe(400)
    expect((await start(fresh.admin, { year: thisYear - 2 })).status).toBe(201)
    expect((await read(fresh.admin, thisYear - 2)).periodEnd).toBe(`${thisYear - 2}-06-30`)
  })

  test('only financial years that have started, at most five back, one report each', async () => {
    expect((await start(admin, { year: thisYear + 1 })).status).toBe(400) // calendar year: next year hasn't started
    expect((await start(admin, { year: thisYear - 6 })).status).toBe(400)
    const twice = await start(admin, { year: thisYear - 1 })
    expect(twice.status).toBe(409)
    expect(twice.body.error.code).toBe('report_exists')
  })

  test('reliefs must be available for the report, each once, with a reason', async () => {
    const relief = (relief: string, reason = 'First years of reporting') => ({ relief, reason })
    // Starter reports use none
    expect((await start(admin, { year: thisYear - 2, type: 'starter', reliefs: [relief('no_scope_3')] })).status).toBe(400)
    // "No comparatives" only in a first report
    expect((await start(admin, { year: thisYear - 2, firstReport: false, reliefs: [relief('no_comparatives')] })).status).toBe(400)
    expect((await start(admin, { year: thisYear - 2, reliefs: [relief('no_scope_3'), relief('no_scope_3')] })).status).toBe(400)
    expect((await start(admin, { year: thisYear - 2, reliefs: [relief('no_scope_3', '  ')] })).status).toBe(400)
    // Group 1 reported from 2025 with reliefs for two periods: none left for a period starting in 2027 or later
    if (thisYear - 2 >= 2027) {
      expect((await start(admin, { year: thisYear - 2, nsrfGroup: 'group_1', reliefs: [relief('no_scope_3')] })).status).toBe(400)
    }
    const used = await start(admin, { year: thisYear - 2, reliefs: [relief('no_scope_3'), relief('no_comparatives')] })
    expect(used.status, JSON.stringify(used.body)).toBe(201)
    expect((await read(admin, thisYear - 2)).reliefs).toEqual([relief('no_scope_3'), relief('no_comparatives')])
  })

  test('the list shows each report with its approved sections, newest first', async () => {
    const list = (await manager.get(BASE)).body
    expect(list.financialYearEndMonth).toBe(12)
    expect(list.items.map((item: { year: number }) => item.year)).toEqual(
      [...list.items.map((item: { year: number }) => item.year)].sort((a, b) => b - a),
    )
    const last = list.items.find((item: { year: number }) => item.year === thisYear - 1)
    expect(last).toMatchObject({ type: 's2', sections: { total: 12 }, periodStart: `${thisYear - 1}-01-01` })
  })
})

describe('answers', () => {
  test('are checked with the same rules as the form', async () => {
    const message = async (answers: Record<string, unknown>) => (await answer(admin, answers)).body.error?.message
    expect(await message({ 'about.no_such': { value: 'x' } })).toMatch(/Unknown question/)
    expect(await message({ 'targets.has_targets': { value: 'maybe' } })).toMatch(/Targets.*Choose one of the options/)
    expect(await message({ 'about.entity_name': { notApplicable: 'No name' } })).toMatch(/must be answered/)
    expect(await message({ 'governance.oversight_body': { notApplicable: ' ' } })).toMatch(/why/)
    expect(await message({ 'governance.oversight_body': { value: 'Board\u0000' } })).toMatch(/can’t be saved/)
    expect((await admin.patch(`${BASE}/${thisYear - 1}/answers`, { answers: {} })).status).toBe(400)
    expect((await answer(admin, { 'about.entity_name': { value: 'X' } }, thisYear - 3)).status).toBe(404)
  })

  test('two people saving different answers keep both; null removes one; sections count the change', async () => {
    const before = (await sectionOf('governance'))?.version ?? 0
    const [first, second] = await Promise.all([
      answer(admin, { 'governance.oversight_body': { value: 'The board' }, 'about.entity_name': { value: 'Test Bhd' } }),
      answer(manager, { 'governance.management_role': { value: 'The CFO' }, 'emissions.scope_3_categories': { value: ['c6', 'c1'] } }),
    ])
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(first.body.updatedBy).toMatchObject({ name: admin.name })
    expect(first.body.sections.map((one: { id: string }) => one.id)).toEqual(['about', 'governance'])

    const report = await read(manager)
    expect(report.answers).toMatchObject({
      'governance.oversight_body': { value: 'The board' },
      'governance.management_role': { value: 'The CFO' },
      'about.entity_name': { value: 'Test Bhd' },
      'emissions.scope_3_categories': { value: ['c1', 'c6'] },
    })
    expect((await sectionOf('governance')).version).toBe(before + 2)

    expect((await answer(admin, { 'governance.management_role': null })).status).toBe(200)
    expect((await read(admin)).answers['governance.management_role']).toBeUndefined()
  })
})

describe('section texts', () => {
  test('a save on top of an older text is refused with the current one', async () => {
    const first = await write(admin, 'strategy', 'First draft.', 0)
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.textVersion).toBe(1)
    expect((await write(manager, 'strategy', 'Second draft.', 1)).body.textVersion).toBe(2)

    // The Admin's page still has version 1
    const stale = await write(admin, 'strategy', 'Overwrite?', 1)
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: { code: 'section_changed' }, current: { text: 'Second draft.', textVersion: 2 } })
    expect((await sectionOf('strategy')).text).toBe('Second draft.')
  })

  test('only sections of the report, within the limits', async () => {
    expect((await write(admin, 'no_such_section', 'Text', 0)).status).toBe(400)
    expect((await write(admin, 'governance', 'x'.repeat(20_001), 0)).status).toBe(400)
    expect((await write(admin, 'governance', 'Bad \u0000 text', 0)).status).toBe(400)
    // A Starter report has no Strategy section
    expect((await start(admin, { year: thisYear - 3, type: 'starter', firstReport: false })).status).toBe(201)
    const starterOnly = await write(admin, 'strategy', 'Text', 0, thisYear - 3)
    expect(starterOnly.status).toBe(400)
    expect(starterOnly.body.error.message).toMatch(/isn’t part of this report/)
  })
})

describe('owners', () => {
  test('anyone who works on reports can give a section to an Admin or Manager, themselves or nobody', async () => {
    const path = `${BASE}/${thisYear - 1}/sections/targets/assignee`
    const toAdmin = await manager.put(path, { userId: admin.id })
    expect(toAdmin.status, JSON.stringify(toAdmin.body)).toBe(200)
    expect(toAdmin.body.assignee).toEqual({ id: admin.id, name: admin.name })
    expect((await admin.put(path, { userId: admin.id })).status).toBe(200)
    expect((await manager.put(path, { userId: manager.id })).body.assignee.id).toBe(manager.id)

    // Members can't see reports, and outsiders aren't in the company
    expect((await admin.put(path, { userId: member.id })).status).toBe(400)
    const outsider = await createCompany(api, { template: false })
    expect((await admin.put(path, { userId: outsider.admin.id })).status).toBe(400)

    const report = await read(admin)
    expect(report.people.map((one: { id: string }) => one.id).sort()).toEqual([admin.id, manager.id].sort())
    expect(report.sections.find((one: { id: string }) => one.id === 'targets').assignee.id).toBe(manager.id)

    expect((await admin.put(path, { userId: null })).body.assignee).toBeNull()
  })

  test('someone who becomes a Member no longer owns a section', async () => {
    const later = await addMember(api, company, 'manager', 'Lee Later')
    const path = `${BASE}/${thisYear - 1}/sections/resilience/assignee`
    expect((await admin.put(path, { userId: later.id })).status).toBe(200)
    const demoted = await admin.post('/auth/organization/update-member-role', {
      memberId: await memberIdOf(later),
      role: 'member',
    })
    expect(demoted.status, JSON.stringify(demoted.body)).toBe(200)
    expect((await sectionOf('resilience')).assignee).toBeNull()
  })
})

async function memberIdOf(person: Person) {
  const response = await admin.get(`/auth/organization/list-members?organizationId=${company.id}`)
  return response.body.members.find((one: { userId: string }) => one.userId === person.id).id
}

describe('approving', () => {
  const targets = (answers: Record<string, unknown>) => answer(manager, answers)

  test('needs every required answer, a text and the version the person saw', async () => {
    const empty = await approve(admin, 'targets', (await sectionOf('targets'))?.version ?? 0)
    expect(empty.status).toBe(400)
    expect(empty.body.error.message).toMatch(/needs an answer/)

    await targets({ 'targets.has_targets': { value: 'no' } })
    const unwritten = await approve(admin, 'targets', (await sectionOf('targets')).version)
    expect(unwritten.body.error.message).toMatch(/Write the section text/)

    const written = await write(manager, 'targets', 'We have no climate targets yet.', (await sectionOf('targets')).textVersion)
    expect(written.status).toBe(200)
    // The page still had the version from before the text was written
    const stale = await approve(admin, 'targets', written.body.version - 1)
    expect(stale.status).toBe(409)
    expect(stale.body.current.version).toBe(written.body.version)

    // People may approve their own work
    const approved = await approve(manager, 'targets', written.body.version)
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)
    const section = await sectionOf('targets')
    expect(section).toMatchObject({ approvedBy: { id: manager.id }, needsCheck: false })
    expect((await approve(admin, 'targets', section.version)).body.error.message).toMatch(/already approved/)
    const list = (await admin.get(BASE)).body.items.find((item: { year: number }) => item.year === thisYear - 1)
    expect(list.sections.approved).toBe(1)
  })

  test('a change afterwards (answer or text) means it has to be checked again', async () => {
    await targets({ 'targets.has_targets': { value: 'yes' } })
    let section = await sectionOf('targets')
    expect(section).toMatchObject({ needsCheck: true, approvedBy: { id: manager.id } })
    expect((await admin.get(BASE)).body.items.find((item: { year: number }) => item.year === thisYear - 1).sections.approved).toBe(0)

    // Approving again needs the new required answers
    expect((await approve(admin, 'targets', section.version)).status).toBe(400)
    await targets({ 'targets.has_targets': { value: 'no' } })
    section = await sectionOf('targets')
    expect((await approve(admin, 'targets', section.version)).status).toBe(200)

    await write(admin, 'targets', 'Still no climate targets.', section.textVersion)
    expect((await sectionOf('targets')).needsCheck).toBe(true)
  })
})

describe('settings', () => {
  test('a relief that removes questions sends an approved section back for checking', async () => {
    const year = thisYear - 1
    // Answer what the Emissions section needs (Scope 3 included), write it and approve it
    await fillRequired('emissions', year)
    expect((await read(admin, year)).answers['emissions.scope_3_categories']).toBeDefined()
    const written = await write(admin, 'emissions', 'Our emissions.', (await sectionOf('emissions'))?.textVersion ?? 0)
    expect(written.status).toBe(200)
    const approved = await approve(admin, 'emissions', written.body.version)
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)

    const changed = await admin.patch(`${BASE}/${year}/settings`, {
      reliefs: [{ relief: 'no_scope_3', reason: 'First two years.' }],
    })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(changed.body.checkAgain).toContain('emissions')
    expect(changed.body.checkAgain).not.toContain('targets')
    expect((await sectionOf('emissions')).needsCheck).toBe(true)

    // The NSRF group alone changes no questions
    expect((await admin.patch(`${BASE}/${year}/settings`, { nsrfGroup: 'voluntary' })).body.checkAgain).toEqual([])
    // Reliefs that don't fit are refused
    expect((await admin.patch(`${BASE}/${year}/settings`, { type: 'starter' })).status).toBe(400)
    expect((await admin.patch(`${BASE}/${year}/settings`, { type: 'starter', reliefs: [] })).status).toBe(200)
    expect((await read(admin, year)).type).toBe('starter')
    expect((await admin.patch(`${BASE}/${year}/settings`, { type: 's2' })).status).toBe(200)
    expect((await admin.patch(`${BASE}/${year}/settings`, {})).status).toBe(400)
  })
})

/** Answers every still-missing required question of a section with something valid */
async function fillRequired(sectionId: string, year: number) {
  const { IFRS_SECTIONS, askedQuestions, isAnswered } = await import('@hub/shared/ifrs')
  const section = IFRS_SECTIONS.find((one) => one.id === sectionId)!
  const report = await read(admin, year)
  const answers: Record<string, unknown> = {}
  for (const question of askedQuestions(section, { setup: report, answers: report.answers })) {
    const key = `${sectionId}.${question.key}`
    if (question.optional || isAnswered(report.answers[key])) continue
    answers[key] =
      question.kind === 'choice'
        ? { value: question.options![0]!.id }
        : question.kind === 'multi'
          ? { value: [question.options![0]!.id] }
          : question.kind === 'number'
            ? { value: 1 }
            : { value: 'Answered.' }
  }
  if (Object.keys(answers).length > 0) expect((await answer(admin, answers, year)).status).toBe(200)
}

describe('history and deleting', () => {
  test('the history names what changed', async () => {
    const history = (await manager.get(`${BASE}/${thisYear - 1}/history`)).body
    const parts = history.items.flatMap((item: { changed: string[] }) => item.changed)
    expect(parts).toEqual(
      expect.arrayContaining(['created', 'governance', 'strategy:text', 'targets:assigned', 'targets:approved', 'settings']),
    )
  })

  test('only Admins delete a report, and everything in it goes', async () => {
    const year = thisYear - 3
    expect((await manager.delete(`${BASE}/${year}`)).status).toBe(403)
    expect((await admin.delete(`${BASE}/${year}`)).status).toBe(204)
    expect((await admin.get(`${BASE}/${year}`)).status).toBe(404)
    expect((await admin.delete(`${BASE}/${year}`)).status).toBe(404)
    // The year can be started again, empty
    expect((await start(admin, { year, type: 'starter', firstReport: false })).status).toBe(201)
    expect((await read(admin, year)).answers).toEqual({})
  })
})
