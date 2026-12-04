import { describe, expect, test } from 'vitest'
import {
  EMPTY_SECTION_STATE,
  IFRS_QUESTIONS,
  IFRS_RELIEFS,
  IFRS_SECTIONS,
  answerKey,
  approvalProblem,
  askedKeys,
  askedQuestions,
  availableReliefs,
  financialYear,
  financialYearLabel,
  hasAnswers,
  isStorableText,
  parseIfrsAnswer,
  reportSections,
  sectionProgress,
  sectionStatus,
  startedFinancialYears,
  type IfrsAnswers,
  type IfrsSectionState,
  type IfrsSetup,
} from './ifrs'

const section = (id: string) => IFRS_SECTIONS.find((other) => other.id === id)!
const question = (sectionId: string, key: string) => IFRS_QUESTIONS.get(answerKey(sectionId, key))!.question
const s2: Pick<IfrsSetup, 'type' | 'reliefs'> = { type: 's2', reliefs: [] }
const starter: Pick<IfrsSetup, 'type' | 'reliefs'> = { type: 'starter', reliefs: [] }

describe('the list', () => {
  test('has unique, stable-looking keys', () => {
    const ids = IFRS_SECTIONS.map((one) => one.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const { id, questions } of IFRS_SECTIONS) {
      const keys = questions.map((one) => one.key)
      expect(new Set(keys).size, id).toBe(keys.length)
      for (const key of [id, ...keys]) expect(key).toMatch(/^[a-z][a-z0-9_]*$/)
      for (const one of questions) {
        const optionIds = (one.options ?? []).map((option) => option.id)
        expect(new Set(optionIds).size, one.key).toBe(optionIds.length)
        expect(['choice', 'multi'].includes(one.kind), one.key).toBe(optionIds.length > 0)
        expect(one.refs.length, one.key).toBeGreaterThan(0)
      }
    }
  })

  test('only shows a question after a choice in the same section, asked at the same or a lower level', () => {
    for (const { id, questions } of IFRS_SECTIONS) {
      for (const one of questions) {
        if (!one.showIf) continue
        const parent = questions.find((other) => other.key === one.showIf!.key)
        expect(parent, `${id}.${one.key}`).toBeDefined()
        expect(parent!.kind).toBe('choice')
        for (const option of one.showIf.is) expect(parent!.options!.map((o) => o.id)).toContain(option)
        expect(parent!.level === 'starter' || one.level === 's2', one.key).toBe(true)
      }
    }
  })

  test('a Starter report is the short one; an S2 report has every section', () => {
    expect(reportSections('starter').map((one) => one.id)).toEqual(['about', 'governance', 'risks_opportunities', 'emissions', 'targets'])
    expect(reportSections('s2')).toHaveLength(IFRS_SECTIONS.length)
    // A Starter section has questions for Starter reports
    for (const one of reportSections('starter')) expect(askedQuestions(one, { setup: starter, answers: {} }).length).toBeGreaterThan(0)
  })
})

describe('what is asked', () => {
  test('S2 asks more than Starter in the same section', () => {
    const governance = section('governance')
    const forStarter = askedQuestions(governance, { setup: starter, answers: {} }).map((one) => one.key)
    const forS2 = askedQuestions(governance, { setup: s2, answers: {} }).map((one) => one.key)
    expect(forStarter).toEqual(['oversight_body', 'oversight_informed', 'management_role'])
    expect(forS2).toEqual(expect.arrayContaining(forStarter))
    expect(forS2.length).toBeGreaterThan(forStarter.length)
  })

  test('follow-up questions appear after the answer that needs them', () => {
    const targets = section('targets')
    const keys = (answers: IfrsAnswers) => askedQuestions(targets, { setup: s2, answers }).map((one) => one.key)
    expect(keys({})).toEqual(['has_targets'])
    expect(keys({ 'targets.has_targets': { value: 'no' } })).toEqual(['has_targets'])
    const withTargets = keys({ 'targets.has_targets': { value: 'yes' } })
    expect(withTargets).toContain('targets')
    expect(withTargets).not.toContain('carbon_credits_details')
    expect(keys({ 'targets.has_targets': { value: 'yes' }, 'targets.carbon_credits': { value: 'yes' } })).toContain('carbon_credits_details')
  })

  test('a relief used takes its questions away', () => {
    const emissions = section('emissions')
    const keys = (reliefs: IfrsSetup['reliefs']) =>
      askedQuestions(emissions, { setup: { type: 's2', reliefs }, answers: {} }).map((one) => one.key)
    expect(keys([])).toContain('scope_3_categories')
    expect(keys([{ relief: 'no_scope_3', reason: 'First years' }])).not.toContain('scope_3_categories')
  })

  test('a section is complete when every required question has an answer or a reason', () => {
    const targets = section('targets')
    const progress = (answers: IfrsAnswers) => sectionProgress(targets, { setup: starter, answers })
    expect(progress({})).toMatchObject({ complete: false, missing: ['has_targets'], answered: 0 })
    expect(progress({ 'targets.has_targets': { value: 'no' } })).toMatchObject({ complete: true, missing: [] })
    expect(progress({ 'targets.has_targets': { value: 'yes' }, 'targets.targets': { value: ' ' } })).toMatchObject({
      complete: false,
      missing: ['targets', 'targets_progress'],
    })
    expect(
      progress({
        'targets.has_targets': { value: 'yes' },
        'targets.targets': { value: 'Cut Scope 1 and 2 by 30% by 2030 from 2023.' },
        'targets.targets_progress': { notApplicable: 'The target was set this year.' },
      }),
    ).toMatchObject({ complete: true, answered: 3 })
  })

  test('optional questions never hold a section back', () => {
    const strategy = section('strategy')
    const answers: IfrsAnswers = {}
    for (const one of askedQuestions(strategy, { setup: s2, answers })) {
      if (!one.optional) answers[answerKey('strategy', one.key)] = one.kind === 'choice' ? { value: 'no' } : { value: 'Text' }
    }
    expect(sectionProgress(strategy, { setup: s2, answers }).complete).toBe(true)
  })
})

describe('reliefs', () => {
  const reliefs = (nsrfGroup: IfrsSetup['nsrfGroup'], periodStartYear: number, firstReport = false) =>
    availableReliefs({ type: 's2', nsrfGroup, firstReport, periodStartYear })

  test('last for 2 periods for Groups 1 and 2, and 3 for Group 3', () => {
    expect(reliefs('group_1', 2025)).toEqual(['climate_first', 'principal_segments', 'no_scope_3'])
    expect(reliefs('group_1', 2026)).toHaveLength(3)
    expect(reliefs('group_1', 2027)).toEqual([])
    expect(reliefs('group_2', 2027)).toHaveLength(3)
    expect(reliefs('group_2', 2028)).toEqual([])
    expect(reliefs('group_3', 2029)).toHaveLength(3)
    expect(reliefs('group_3', 2030)).toEqual([])
  })

  test('are open to voluntary reports and early ones; no comparatives only in a first report', () => {
    expect(reliefs('voluntary', 2035)).toEqual(['climate_first', 'principal_segments', 'no_scope_3'])
    expect(reliefs('group_3', 2025)).toHaveLength(3)
    expect(reliefs('group_1', 2030, true)).toEqual(['no_comparatives'])
    expect(reliefs('voluntary', 2026, true)).toEqual([...IFRS_RELIEFS])
  })

  test('are only for IFRS S2 reports', () => {
    expect(availableReliefs({ type: 'starter', nsrfGroup: 'voluntary', firstReport: true, periodStartYear: 2026 })).toEqual([])
  })
})

describe('financialYear', () => {
  test.each([
    [2026, 12, '2026-01-01', '2026-12-31'],
    [2026, 6, '2025-07-01', '2026-06-30'],
    [2028, 2, '2027-03-01', '2028-02-29'],
    [2026, 1, '2025-02-01', '2026-01-31'],
  ])('FY ending %i-%i runs from %s to %s', (year, month, start, end) => {
    expect(financialYear(year, month)).toEqual({ start, end })
  })
})

describe('startedFinancialYears', () => {
  test('the newest is the one that has started; then five years back', () => {
    expect(startedFinancialYears(12, '2026-12-03')).toEqual([2026, 2025, 2024, 2023, 2022, 2021])
    // A June year end: FY2027 started on 1 July 2026
    expect(startedFinancialYears(6, '2026-12-03')[0]).toBe(2027)
    expect(startedFinancialYears(6, '2026-06-30')[0]).toBe(2026)
    expect(startedFinancialYears(6, '2026-07-01')[0]).toBe(2027)
    expect(startedFinancialYears(12, '2027-01-01')[0]).toBe(2027)
  })

  test('labels', () => {
    expect(financialYearLabel(2026, 12)).toBe('2026')
    expect(financialYearLabel(2026, 6)).toBe('FY2026 (Jul 2025 to Jun 2026)')
  })
})

describe('section status', () => {
  const targets = section('targets')
  const yes: IfrsAnswers = { 'targets.has_targets': { value: 'yes' } }
  const no: IfrsAnswers = { 'targets.has_targets': { value: 'no' } }
  const approvedAt = '2026-12-01T00:00:00Z'
  const status = (answers: IfrsAnswers, state: Partial<IfrsSectionState> = {}) =>
    sectionStatus(targets, { setup: starter, answers }, { ...EMPTY_SECTION_STATE, ...state })
  const problem = (answers: IfrsAnswers, state: Partial<IfrsSectionState> = {}) =>
    approvalProblem(targets, { setup: starter, answers }, { ...EMPTY_SECTION_STATE, ...state })

  test('follows the answers and the text', () => {
    expect(status({})).toBe('not_started')
    expect(status({}, { text: 'Started writing.' })).toBe('needs_information')
    expect(status(yes)).toBe('needs_information')
    expect(status(no)).toBe('ready_to_write')
    expect(status(no, { text: '  ' })).toBe('ready_to_write')
    expect(status(no, { text: 'No targets yet.' })).toBe('to_review')
  })

  test('an approval holds until something changes', () => {
    expect(status(no, { text: 'Text', approvedAt })).toBe('approved')
    expect(status(yes, { text: 'Text', approvedAt, needsCheck: true })).toBe('check_again')
  })

  test('approving needs the answers and the text, and not twice', () => {
    expect(problem({})).toBe('One question still needs an answer.')
    expect(problem(yes, { text: 'Text' })).toBe('2 questions still need an answer.')
    expect(problem(no)).toBe('Write the section text first.')
    expect(problem(no, { text: 'Text' })).toBeNull()
    expect(problem(no, { text: 'Text', approvedAt })).toMatch(/already approved/)
    expect(problem(no, { text: 'Text', approvedAt, needsCheck: true })).toBeNull()
  })

  test('askedKeys changes only for the sections a setting affects', () => {
    const before = askedKeys('s2', [], {})
    const after = askedKeys('s2', [{ relief: 'no_scope_3', reason: 'r' }], {})
    expect([...before.keys()].filter((id) => before.get(id) !== after.get(id))).toEqual(['emissions'])
    const starterKeys = askedKeys('starter', [], {})
    expect(starterKeys.get('strategy')).toBe('')
    expect(starterKeys.get('governance')).not.toBe(before.get('governance'))
  })
})

test('isStorableText', () => {
  expect(isStorableText('Plain text, an emoji 🌿 and Malay: Semenanjung')).toBe(true)
  expect(isStorableText('NUL \u0000')).toBe(false)
  expect(isStorableText('half \ud83c')).toBe(false)
  expect(isStorableText('\udf3f other half')).toBe(false)
})

describe('hasAnswers (what "Draft with AI" needs)', () => {
  test('any answer of a question the report asks counts; a "doesn’t apply" too; others don’t', () => {
    const governance = section('governance')
    const has = (answers: IfrsAnswers, setup = s2) => hasAnswers(governance, { setup, answers })
    expect(has({})).toBe(false)
    expect(has({ 'governance.oversight_body': { value: 'The board' } })).toBe(true)
    expect(has({ 'governance.oversight_mandate': { notApplicable: 'No written mandate yet' } })).toBe(true)
    // An S2 question, in a Starter report: not asked, so not an answer to draft from
    expect(has({ 'governance.oversight_mandate': { value: 'Board charter' } }, starter)).toBe(false)
    expect(has({ 'strategy.progress': { value: 'Elsewhere' } })).toBe(false)
  })
})

describe('parseIfrsAnswer', () => {
  test.each([
    ['text', question('governance', 'oversight_body'), { value: 'The board' }, { value: 'The board' }],
    ['choice', question('targets', 'has_targets'), { value: 'yes' }, { value: 'yes' }],
    ['multi, in the order of the options', question('emissions', 'scope_3_categories'), { value: ['c6', 'c1', 'c6'] }, { value: ['c1', 'c6'] }],
    ['number', question('climate_metrics', 'carbon_price'), { value: 120.5 }, { value: 120.5 }],
    ['doesn’t apply, with a reason', question('governance', 'oversight_body'), { notApplicable: 'No board' }, { notApplicable: 'No board' }],
    ['removing it', question('governance', 'oversight_body'), null, null],
  ])('accepts %s', (_, one, input, answer) => {
    expect(parseIfrsAnswer(one, input)).toEqual({ ok: true, answer })
  })

  test.each([
    ['a choice that does not exist', question('targets', 'has_targets'), { value: 'maybe' }],
    ['text for a choice', question('targets', 'has_targets'), { value: ['yes'] }],
    ['an unknown option', question('emissions', 'scope_3_categories'), { value: ['c16'] }],
    ['a negative number', question('climate_metrics', 'carbon_price'), { value: -1 }],
    ['a percentage over 100', question('climate_metrics', 'remuneration_share'), { value: 101 }],
    ['a number as text', question('climate_metrics', 'carbon_price'), { value: '120' }],
    ['too much text', question('governance', 'oversight_body'), { value: 'x'.repeat(10_001) }],
    ['a long line', question('about', 'entity_name'), { value: 'x'.repeat(301) }],
    ['doesn’t apply without a reason', question('governance', 'oversight_body'), { notApplicable: ' ' }],
    ['doesn’t apply where it must be answered', question('about', 'entity_name'), { notApplicable: 'No name' }],
    ['something else', question('governance', 'oversight_body'), 'The board'],
    ['a NUL character', question('governance', 'oversight_body'), { value: 'The \u0000 board' }],
    ['half an emoji in a reason', question('governance', 'oversight_body'), { notApplicable: 'No \ud83c board' }],
  ])('refuses %s', (_, one, input) => {
    expect(parseIfrsAnswer(one, input)).toMatchObject({ ok: false })
  })
})
