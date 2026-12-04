import { createHash } from 'node:crypto'
import { and, eq, inArray, sql, type Database } from '@hub/db'
import { ifrsReportEdits, ifrsReports, ifrsSections, users, type IfrsAiDraft } from '@hub/db/schema'
import {
  IFRS_AI_LIMITS,
  IFRS_LIMITS,
  IFRS_RELIEF_INFO,
  NSRF_GROUP_INFO,
  askedQuestions,
  hasAnswers,
  isAnswered,
  reportSections,
  answerKey,
  type IfrsAnswer,
  type IfrsAnswers,
  type IfrsQuestion,
  type IfrsReliefUse,
  type IfrsReportType,
  type IfrsSection,
  type NsrfGroup,
} from '@hub/shared/ifrs'
import type { AiConfig } from '../ai/config'
import {
  DraftAnswer,
  checkDraft,
  draftPrompt,
  fillFigures,
  tidyDraft,
  type Draft,
  type DraftIssue,
  type Fact,
} from '../ai/draft'
import { runAi, type AiFailure } from '../ai/run'
import { dateText, emissionFacts, figuresOf, readIfrsFigures, type IfrsFigures } from './ifrs-figures'
import { recordEdit, type Transaction } from './report-history'

/*
  "Draft with AI" for the sections of an IFRS report (routes/ifrs.ts is the
  HTTP side; people's roles are checked there).

  - The AI writes a section from its answers (and, in the greenhouse gas
    section, the financial year's figures), in English. Numbered facts only;
    figures as placeholders the app fills in; what it couldn't find goes in
    "missing". Our own words describe each section: no text of the standards.
  - A draft with a serious problem isn't saved (and our AI doesn't charge the
    company for it). Smaller problems are highlighted, and must be ticked
    before the draft is used.
  - An empty section gets a clean draft as its text at once. Otherwise the
    draft waits beside the text for "Use this" or "Keep mine": AI never
    replaces what someone wrote by itself.
  - "Change with AI" sends the current text as a fact, with the person's
    request (which can't change the rules).
*/

export type Refused = { refused: AiFailure | { status: 400 | 404 | 409; code: string; message: string } }
const refuse = (status: 400 | 404 | 409, code: string, message: string): Refused => ({ refused: { status, code, message } })

const notFound = refuse(404, 'not_found', 'There is no report for that financial year.')
const notInReport = refuse(400, 'invalid_request', 'That section isn’t part of this report.')
const waiting = refuse(409, 'draft_waiting', 'There is already a new AI draft for this section. Use it or keep your text first.')
const noDraft = refuse(409, 'no_draft', 'There is no AI draft waiting for this section.')

/* ---------- What a section is written from ---------- */

type ReportContext = {
  type: IfrsReportType
  nsrfGroup: NsrfGroup
  firstReport: boolean
  reliefs: IfrsReliefUse[]
  answers: IfrsAnswers
  periodStart: string
  periodEnd: string
}

const uses = (report: Pick<ReportContext, 'reliefs'>, relief: IfrsReliefUse['relief']) => report.reliefs.some((use) => use.relief === relief)

/** How each section is described to the AI, where its description for people doesn't fit */
const AI_SECTION_INFO: Record<string, string> = {
  about:
    'who the report is about and what it covers, the period, the transition reliefs it uses and why, and the judgements and sources behind it',
  emissions:
    "how the company measures its greenhouse gas emissions, and its emissions in the financial year, with each scope's figure",
}

const AI_SECTION_EXTRA: Record<string, string> = {
  emissions:
    'Give the total and each scope that has a figure. Say that Scope 2 is location-based (worked out with the grid’s average ' +
    'emission factors). If the facts give the previous financial year’s figures, give them too, without comparing or ' +
    'calculating anything. If they say a figure is not reported because of a relief, say so.',
  about: 'If the report uses transition reliefs, name each one and give its reason.',
}

function answerText(question: IfrsQuestion, answer: IfrsAnswer): string {
  if ('notApplicable' in answer) return `Doesn't apply to the company. Reason: ${answer.notApplicable}`
  const { value } = answer
  const label = (id: string) => question.options?.find((option) => option.id === id)?.label ?? id
  if (Array.isArray(value)) return value.map(label).join('; ')
  if (typeof value === 'number') {
    const amount = value.toLocaleString('en-GB', { maximumFractionDigits: 6 })
    return question.unit === '%' ? `${amount}%` : `${amount}${question.unit ? ` ${question.unit}` : ''}`
  }
  return question.options ? label(value) : value
}

/** Exactly what the AI gets for a section (and what the page shows as "what is sent") */
export function sectionFacts(section: IfrsSection, report: ReportContext, figures: IfrsFigures | null): Fact[] {
  const facts: Fact[] = []
  const text = (id: string, label: string, value: string) => facts.push({ id, kind: 'text', label, value })
  text('P1', 'The financial year', `${dateText(report.periodStart)} to ${dateText(report.periodEnd)}`)

  if (section.id === 'about') {
    if (report.type === 's2') {
      const group = NSRF_GROUP_INFO[report.nsrfGroup]
      text('R1', 'Group under Malaysia’s National Sustainability Reporting Framework', `${group.label}: ${group.info}`)
      text('R2', 'First report on climate-related disclosures', report.firstReport ? 'Yes' : 'No')
    }
    report.reliefs.forEach((use, index) => {
      const info = IFRS_RELIEF_INFO[use.relief]
      text(`R${index + 3}`, `Transition relief used: ${info.label} (${info.info})`, `Reason: ${use.reason}`)
    })
  }

  let number = 0
  for (const question of askedQuestions(section, { setup: report, answers: report.answers })) {
    const answer = report.answers[answerKey(section.id, question.key)]
    number++
    if (answer && isAnswered(answer)) text(`A${number}`, question.label, answerText(question, answer))
  }

  if (section.id === 'emissions' && figures) facts.push(...reportEmissionFacts(report, figures))
  return facts
}

/** The greenhouse gas section's figures for this report: without Scope 3 or comparatives when it uses those reliefs */
export function reportEmissionFacts(report: Pick<ReportContext, 'reliefs' | 'firstReport'>, figures: IfrsFigures) {
  return emissionFacts(figures, {
    scope3: !uses(report, 'no_scope_3'),
    comparatives: !(report.firstReport && uses(report, 'no_comparatives')),
  })
}

/** What to write. Optional questions only when answered (otherwise they'd be listed as missing). */
export function sectionTask(section: IfrsSection, report: ReportContext) {
  const points = askedQuestions(section, { setup: report, answers: report.answers }).filter(
    (question) => !question.optional || isAnswered(report.answers[answerKey(section.id, question.key)]),
  )
  const list = points.map((question, index) => `${index + 1}. ${question.label}`).join('\n')
  return (
    `Write the "${section.title}" section of a company's climate-related disclosures for its financial year (fact P1). ` +
    `The section covers ${AI_SECTION_INFO[section.id] ?? section.info.replace(/\.$/, '').toLowerCase()}.` +
    (list ? `\nWrite about these points, in this order, as far as the facts give them:\n${list}\n` : '\n') +
    'Write as the company ("we"), in a formal, plain style for investors and lenders. Use every answer and keep its ' +
    'details. When an answer says a point doesn’t apply, say so briefly with its reason.' +
    (AI_SECTION_EXTRA[section.id] ? ` ${AI_SECTION_EXTRA[section.id]}` : '')
  )
}

function changeTask(section: IfrsSection) {
  return (
    `Change the text of the "${section.title}" section of a company's climate-related disclosures as "change_request" ` +
    'asks. It covers what "current_text" covers: use other facts only if change_request asks for them. Keep the ' +
    'formal, plain style, written as the company ("we").'
  )
}

const LENGTH = 'One to eight paragraphs, as the content needs; each paragraph about one point or a few related ones.'

/** A person's text as a fact, so its statements count as supported when it's changed */
const CURRENT_TEXT = 'T1'

/* ---------- Highlights ---------- */

export type Highlight = { key: string; paragraph: number | null; code: DraftIssue['code']; detail: string }

/** Points a person must check before using a draft. Worked out every time, never stored. */
export function highlightsOf({ paragraphs, facts }: Pick<IfrsAiDraft, 'paragraphs' | 'facts'>): Highlight[] {
  return checkDraft({ paragraphs, missing: [] }, facts).map((issue) => {
    const text = issue.paragraph === null ? '' : paragraphs[issue.paragraph]!.text
    // The paragraph's text is part of the key, so a tick never carries over to another text
    const identity = JSON.stringify([issue.paragraph, issue.code, issue.detail, text])
    return { key: createHash('sha256').update(identity).digest('base64url'), ...issue }
  })
}

/** The draft as one text: figures filled in, paragraphs separated by an empty line */
export const draftText = ({ paragraphs, facts }: Pick<IfrsAiDraft, 'paragraphs' | 'facts'>) =>
  paragraphs.map((paragraph) => fillFigures(paragraph.text, facts)).join('\n\n')

/** The draft as the page shows it */
export async function draftViews(db: Database, drafts: (IfrsAiDraft | null)[]) {
  const ids = [...new Set(drafts.flatMap((draft) => (draft?.draftedBy ? [draft.draftedBy] : [])))]
  const names = new Map(
    ids.length === 0
      ? []
      : (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((row) => [row.id, row.name]),
  )
  return drafts.map((draft) =>
    draft
      ? {
          paragraphs: draft.paragraphs,
          facts: draft.facts,
          missing: draft.missing,
          revision: draft.revision,
          model: draft.model,
          draftedAt: draft.draftedAt,
          draftedBy: draft.draftedBy && names.has(draft.draftedBy) ? { id: draft.draftedBy, name: names.get(draft.draftedBy)! } : null,
          waiting: draft.waiting,
          highlights: draft.waiting ? highlightsOf(draft) : [],
        }
      : null,
  )
}

/* ---------- Reading what a draft needs ---------- */

async function reportFor(db: Database | Transaction, companyId: string, year: number, { lock = false } = {}) {
  const query = db
    .select({
      id: ifrsReports.id,
      type: ifrsReports.type,
      nsrfGroup: ifrsReports.nsrfGroup,
      firstReport: ifrsReports.firstReport,
      reliefs: ifrsReports.reliefs,
      answers: ifrsReports.answers,
      periodStart: ifrsReports.periodStart,
      periodEnd: ifrsReports.periodEnd,
    })
    .from(ifrsReports)
    .where(and(eq(ifrsReports.organizationId, companyId), eq(ifrsReports.year, year)))
  const [report] = lock ? await query.for('update') : await query
  return report
    ? {
        ...report,
        type: report.type as IfrsReportType,
        nsrfGroup: report.nsrfGroup as NsrfGroup,
        reliefs: report.reliefs as IfrsReliefUse[],
        answers: report.answers as IfrsAnswers,
      }
    : null
}

async function sectionRow(db: Database | Transaction, reportId: string, sectionId: string) {
  const [row] = await db
    .select({
      text: ifrsSections.text,
      textVersion: ifrsSections.textVersion,
      version: ifrsSections.version,
      aiDraft: ifrsSections.aiDraft,
    })
    .from(ifrsSections)
    .where(and(eq(ifrsSections.reportId, reportId), eq(ifrsSections.sectionId, sectionId)))
  return row ?? { text: '', textVersion: 0, version: 0, aiDraft: null }
}

const sectionOf = (type: IfrsReportType, sectionId: string) => reportSections(type).find((section) => section.id === sectionId)

/** The facts a draft of this section would be written from right now; null when there's no such report or section */
export async function previewSectionFacts(db: Database, companyId: string, year: number, sectionId: string) {
  const report = await reportFor(db, companyId, year)
  const section = report && sectionOf(report.type, sectionId)
  if (!report || !section) return null
  const figures = section.id === 'emissions' ? await readIfrsFigures(db, companyId, { start: report.periodStart, end: report.periodEnd }) : null
  return sectionFacts(section, report, figures)
}

/* ---------- Drafting ---------- */

export async function draftSection(
  { db, ai }: { db: Database; ai: AiConfig },
  { companyId, userId, year, sectionId, request }: { companyId: string; userId: string; year: number; sectionId: string; request?: string },
): Promise<{ saved: 'text' | 'waiting' } | Refused> {
  const report = await reportFor(db, companyId, year)
  if (!report) return notFound
  const section = sectionOf(report.type, sectionId)
  if (!section) return notInReport
  const row = await sectionRow(db, report.id, sectionId)
  if (row.aiDraft?.waiting) return waiting

  const figures = section.id === 'emissions' ? await readIfrsFigures(db, companyId, { start: report.periodStart, end: report.periodEnd }) : null
  const context = { setup: report, answers: report.answers }
  const facts = sectionFacts(section, report, figures)
  let revision: { text: Draft['paragraphs']; request: string } | undefined
  if (request !== undefined) {
    if (row.text.trim() === '') return refuse(400, 'no_text', 'There is no text to change yet. Draft it first.')
    facts.push({ id: CURRENT_TEXT, kind: 'text', label: "The section's current text, written or checked by a person", value: row.text })
    revision = {
      text: row.text
        .split(/\n\s*\n/)
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => ({ text: part, sources: [CURRENT_TEXT] })),
      request,
    }
  } else if (!hasAnswers(section, context) && !figures?.current) {
    return refuse(409, 'nothing_to_draft', 'Answer at least one question of this section first: the AI writes only from your answers.')
  }

  // Usable: tidy, no serious problem, and short enough to be the section's text
  const usable = (draft: Draft) => {
    const tidy = tidyDraft(draft, facts, IFRS_AI_LIMITS)
    return tidy && draftText({ paragraphs: tidy.paragraphs, facts }).length <= IFRS_LIMITS.sectionTextLength ? tidy : null
  }
  const result = await runAi(
    { db, ai },
    {
      companyId,
      userId,
      // One draft of a section at a time, whoever asks
      feature: `ifrs_section:${year}:${sectionId}`,
      exclusive: true,
      ...draftPrompt({ task: revision ? changeTask(section) : sectionTask(section, report), facts, language: 'en', revision, length: LENGTH }),
      name: 'ifrs_section',
      schema: DraftAnswer,
      maxOutputTokens: 8_000,
      accept: (draft) => usable(draft) !== null,
    },
  )
  if (!result.ok) return { refused: result.failure }
  const tidy = usable(result.data)!
  const draft: IfrsAiDraft = {
    paragraphs: tidy.paragraphs,
    // A change keeps what was missing before: the AI lists the parts of a request it won't do, which aren't missing information
    missing: revision ? (row.aiDraft?.missing ?? []) : tidy.missing,
    facts,
    revision: revision !== undefined,
    model: result.model.label,
    draftedAt: new Date().toISOString(),
    draftedBy: userId,
    waiting: true,
  }

  return db.transaction(async (tx): Promise<{ saved: 'text' | 'waiting' } | Refused> => {
    const locked = await reportFor(tx, companyId, year, { lock: true })
    if (!locked) return notFound
    if (!sectionOf(locked.type, sectionId)) return notInReport
    const now = await sectionRow(tx, locked.id, sectionId)
    if (now.aiDraft?.waiting) return waiting

    // An empty section gets a clean new draft straight away; anything else waits for a person
    const direct = !draft.revision && now.text.trim() === '' && highlightsOf(draft).length === 0
    if (direct) {
      const used = { ...draft, waiting: false }
      await tx.execute(sql`
        insert into ${ifrsSections} (report_id, section_id, text, text_version, version, ai_draft, figures, updated_by)
        values (${locked.id}, ${sectionId}, ${draftText(draft)}, 1, 1, ${JSON.stringify(used)}::jsonb,
                ${figureBaseline(draft)}::jsonb, ${userId})
        on conflict (report_id, section_id) do update set
          text = excluded.text,
          text_version = ${ifrsSections}.text_version + 1,
          version = ${ifrsSections}.version + 1,
          needs_check = ${ifrsSections}.approved_at is not null,
          ai_draft = excluded.ai_draft,
          figures = coalesce(excluded.figures, ${ifrsSections}.figures),
          updated_at = now(),
          updated_by = excluded.updated_by`)
    } else {
      await tx
        .insert(ifrsSections)
        .values({ reportId: locked.id, sectionId, aiDraft: draft, updatedBy: userId })
        .onConflictDoUpdate({ target: [ifrsSections.reportId, ifrsSections.sectionId], set: { aiDraft: draft } })
    }
    await touch(tx, locked.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: locked.id, actorId: userId, changed: [`${sectionId}:${direct ? 'ai_text' : 'ai_draft'}`] })
    return { saved: direct ? 'text' : 'waiting' }
  })
}

/** The figures a draft's text was written with, as JSON (null when it has none) */
function figureBaseline(draft: Pick<IfrsAiDraft, 'facts'>) {
  const figures = figuresOf(draft.facts)
  return figures.length > 0 ? JSON.stringify(figures) : null
}

async function touch(tx: Transaction, reportId: string, userId: string) {
  await tx.update(ifrsReports).set({ updatedAt: sql`now()`, updatedBy: userId }).where(eq(ifrsReports.id, reportId))
}

type Who = { companyId: string; userId: string; year: number; sectionId: string }

/**
 * Replaces the section's text with the waiting draft. Only on top of the text
 * the person saw (`textVersion`), and with every highlighted point ticked.
 */
export async function useDraft(
  db: Database,
  { companyId, userId, year, sectionId, textVersion, confirmed }: Who & { textVersion: number; confirmed: string[] },
): Promise<{ saved: true } | Refused | { changed: { text: string; textVersion: number; version: number } }> {
  return db.transaction(async (tx) => {
    const report = await reportFor(tx, companyId, year, { lock: true })
    if (!report) return notFound
    if (!sectionOf(report.type, sectionId)) return notInReport
    const row = await sectionRow(tx, report.id, sectionId)
    const draft = row.aiDraft
    if (!draft?.waiting) return noDraft
    if (row.textVersion !== textVersion) return { changed: { text: row.text, textVersion: row.textVersion, version: row.version } }
    const ticked = new Set(confirmed)
    if (highlightsOf(draft).some((highlight) => !ticked.has(highlight.key))) {
      return refuse(409, 'not_confirmed', 'Fix or check every highlighted point first.')
    }
    await tx.execute(sql`
      update ${ifrsSections} set
        text = ${draftText(draft)},
        text_version = text_version + 1,
        version = version + 1,
        needs_check = approved_at is not null,
        ai_draft = ${JSON.stringify({ ...draft, waiting: false })}::jsonb,
        figures = coalesce(${figureBaseline(draft)}::jsonb, figures),
        updated_at = now(),
        updated_by = ${userId}
      where report_id = ${report.id} and section_id = ${sectionId}`)
    await touch(tx, report.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: [`${sectionId}:ai_used`] })
    return { saved: true as const }
  })
}

/** "Keep mine" (a waiting draft), or hiding the note about the draft a text came from */
export async function declineDraft(db: Database, { companyId, userId, year, sectionId }: Who): Promise<{ saved: true } | Refused> {
  return db.transaction(async (tx) => {
    const report = await reportFor(tx, companyId, year, { lock: true })
    if (!report) return notFound
    if (!sectionOf(report.type, sectionId)) return notInReport
    const row = await sectionRow(tx, report.id, sectionId)
    if (!row.aiDraft) return noDraft
    await tx
      .update(ifrsSections)
      .set({ aiDraft: null })
      .where(and(eq(ifrsSections.reportId, report.id), eq(ifrsSections.sectionId, sectionId)))
    if (row.aiDraft.waiting) {
      await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: [`${sectionId}:ai_declined`] })
    }
    return { saved: true as const }
  })
}

/** The current figures of the greenhouse gas section, to compare texts with; null when the report has no such section */
export async function currentFigures(db: Database, companyId: string, year: number): Promise<Fact[] | null> {
  const report = await reportFor(db, companyId, year)
  if (!report) return null
  const figures = await readIfrsFigures(db, companyId, { start: report.periodStart, end: report.periodEnd })
  return figuresOf(reportEmissionFacts(report, figures))
}
