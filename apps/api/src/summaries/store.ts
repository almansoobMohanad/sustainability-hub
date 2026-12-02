import { createHash } from 'node:crypto'
import { alias, and, eq, sql, type Database } from '@hub/db'
import { emissionSummaries, emissionSummaryEvents, users, type SummaryProposal } from '@hub/db/schema'
import { SUMMARY_LIMITS, type SummaryLanguage, type SummaryStatus } from '@hub/shared/summaries'
import type { AiConfig } from '../ai/config'
import {
  DraftAnswer,
  checkDraft,
  draftPrompt,
  isBlocking,
  placeholdersIn,
  type Draft,
  type DraftIssue,
  type DraftParagraph,
  type Fact,
} from '../ai/draft'
import { runAi, type AiFailure } from '../ai/run'
import { fingerprint, readSummaryData, summaryChangeTask, summaryFacts, summaryTask } from './facts'

/*
  The written emissions summary of one company and year.

  - The AI writes a draft from the year's facts. A draft with a serious problem
    (a made-up source, a claim of compliance...) isn't saved. The first draft
    becomes the text; later ones wait as a proposal for "Use this" or "Keep
    mine", so AI text never replaces a person's by itself.
  - Smaller problems are highlighted. They're worked out from the text and its
    facts every time (never stored), and each must be fixed or confirmed
    before approving.
  - Any change makes the text "to review" again. When the year's figures no
    longer match the facts it was written from, it's "check again" and can't
    be approved: update its figures, or draft again.

  Every change names the version it's based on, and is refused if someone else
  changed the summary in the meantime. Roles are checked by the routes.
*/

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Row = typeof emissionSummaries.$inferSelect

export type Refused = { refused: AiFailure | { status: 400 | 404 | 409; code: string; message: string } }
const refuse = (status: 400 | 404 | 409, code: string, message: string): Refused => ({
  refused: { status, code, message },
})

const changedMeanwhile = refuse(409, 'summary_changed', 'Someone else changed this summary. Check the new version first.')
const noSummary = refuse(404, 'not_found', 'There is no summary for this year yet.')
const noVerifiedEntries = refuse(
  409,
  'no_verified_entries',
  'A summary needs verified entries. Verify some entries of this year first.',
)

const ofYear = (companyId: string, year: number) =>
  and(eq(emissionSummaries.organizationId, companyId), eq(emissionSummaries.year, year))

/** A highlighted point, with a key the page sends back when someone has checked it */
export type Highlight = { key: string; paragraph: number | null; code: DraftIssue['code'] | 'facts_changed'; detail: string }

function highlightsOf(
  { paragraphs, facts, language }: { paragraphs: DraftParagraph[]; facts: Fact[]; language: SummaryLanguage },
  changedFacts: string[],
): Highlight[] {
  const found: Omit<Highlight, 'key'>[] = [
    ...changedFacts.map((detail) => ({ paragraph: null, code: 'facts_changed' as const, detail })),
    ...checkDraft({ paragraphs, missing: [] }, facts, { language }),
  ]
  // The paragraph's text is part of the key, so a tick never carries over to another text
  return found.map((issue) => {
    const text = issue.paragraph === null ? '' : paragraphs[issue.paragraph].text
    const identity = JSON.stringify([issue.paragraph, issue.code, issue.detail, text])
    return { key: createHash('sha256').update(identity).digest('base64url'), ...issue }
  })
}

function statusOf(row: Row, current: string | null): SummaryStatus {
  if (row.fingerprint !== current) return 'check_again'
  return row.approvedAt ? 'approved' : 'to_review'
}

/** The summary as the page shows it. `full`: for people who can change it; others only get an approved text. */
export async function readSummary(db: Database, companyId: string, year: number, { full }: { full: boolean }) {
  const editor = alias(users, 'editor')
  const approver = alias(users, 'approver')
  const [{ data, counts }, [found]] = await Promise.all([
    readSummaryData(db, companyId, year),
    db
      .select({ row: emissionSummaries, editorName: editor.name, approverName: approver.name })
      .from(emissionSummaries)
      .leftJoin(editor, eq(editor.id, emissionSummaries.updatedBy))
      .leftJoin(approver, eq(approver.id, emissionSummaries.approvedBy))
      .where(ofYear(companyId, year)),
  ])
  const base = { year, verifiedEntries: counts.verified, pendingEntries: counts.pending }
  if (!found) return { ...base, summary: null, proposal: null }

  const { row } = found
  const status = statusOf(row, data ? fingerprint(data, year) : null)
  if (!full && status !== 'approved') return { ...base, summary: null, proposal: null }
  return {
    ...base,
    summary: {
      language: row.language,
      paragraphs: row.paragraphs,
      facts: row.facts,
      status,
      missing: full ? row.missing : [],
      highlights: full ? highlightsOf(row, row.changedFacts) : [],
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: full ? found.editorName : null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      approvedBy: full ? found.approverName : null,
    },
    proposal:
      full && row.proposal
        ? {
            language: row.proposal.language,
            paragraphs: row.proposal.paragraphs,
            facts: row.proposal.facts,
            missing: row.proposal.missing,
            highlights: highlightsOf(row.proposal, []),
          }
        : null,
  }
}

export type SummaryView = Awaited<ReturnType<typeof readSummary>>

async function currentRow(db: Database | Transaction, companyId: string, year: number) {
  const [row] = await db.select().from(emissionSummaries).where(ofYear(companyId, year))
  return row as Row | undefined
}

/** What a draft would be written from: exactly what is sent, for people to look at first */
export async function previewFacts(db: Database, companyId: string, year: number, language: SummaryLanguage) {
  const { data } = await readSummaryData(db, companyId, year)
  return data ? summaryFacts(data, year, language) : null
}

/**
 * Removes what Postgres can't store in JSON (NUL, half of a character pair)
 * and other invisible control characters, except line breaks and tabs.
 */
const clean = (text: string) =>
  text
    .toWellFormed()
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .trim()

/** Tidies an AI answer; null when it can't be used */
function usableDraft(draft: Draft, facts: Fact[]): Draft | null {
  const paragraphs = draft.paragraphs
    .map(({ text, sources }) => ({ text: clean(text), sources: [...new Set(sources.map(clean))] }))
    .filter((paragraph) => paragraph.text !== '')
  const missing = draft.missing
    .map((item) => clean(item.slice(0, 300)))
    .filter(Boolean)
    .slice(0, 10)
  if (paragraphs.length === 0 || paragraphs.length > SUMMARY_LIMITS.paragraphs) return null
  if (paragraphs.some((paragraph) => paragraph.text.length > SUMMARY_LIMITS.paragraphLength)) return null
  const tidy = { paragraphs, missing }
  return checkDraft(tidy, facts).some(isBlocking) ? null : tidy
}

export async function draftSummary(
  { db, ai }: { db: Database; ai: AiConfig },
  {
    companyId,
    userId,
    year,
    language: wanted,
    request,
  }: {
    companyId: string
    userId: string
    year: number
    language: SummaryLanguage
    /** Changes the current text (in its own language) instead of writing a new one */
    request?: string
  },
): Promise<{ saved: true } | Refused> {
  const [{ data }, before] = await Promise.all([
    readSummaryData(db, companyId, year),
    currentRow(db, companyId, year),
  ])
  if (!data) return noVerifiedEntries
  const waiting = refuse(409, 'draft_waiting', 'There is already a new draft. Use it or keep your text first.')
  if (before?.proposal) return waiting
  if (request !== undefined && !before) return noSummary

  const language = request !== undefined && before ? before.language : wanted
  const facts = summaryFacts(data, year, language)
  const revision = request !== undefined && before ? { text: before.paragraphs, request } : undefined
  const result = await runAi(
    { db, ai },
    {
      companyId,
      userId,
      // One draft of a summary at a time, whoever asks
      feature: `emissions_summary:${year}`,
      exclusive: true,
      ...draftPrompt({ task: revision ? summaryChangeTask(year) : summaryTask(year), facts, language, revision }),
      name: 'emissions_summary',
      schema: DraftAnswer,
      maxOutputTokens: 4_000,
      accept: (draft) => usableDraft(draft, facts) !== null,
    },
  )
  if (!result.ok) return { refused: result.failure }
  const draft = usableDraft(result.data, facts)!
  // A change keeps what was missing before. The AI listed the parts of a request it wouldn't do
  // ("that we follow IFRS S2"), which people could read as something to provide.
  const missing = revision && before ? before.missing : draft.missing
  const proposal: SummaryProposal = { language, ...draft, missing, facts, fingerprint: fingerprint(data, year) }

  return db.transaction(async (tx) => {
    // The first draft is the text; someone may have created one in the meantime
    const [created] = await tx
      .insert(emissionSummaries)
      .values({ organizationId: companyId, year, ...proposal, updatedBy: userId })
      .onConflictDoNothing()
      .returning({ id: emissionSummaries.id })
    let summaryId = created?.id
    if (!summaryId) {
      const row = await lockRow(tx, companyId, year)
      if (!row || row.proposal) return waiting
      summaryId = row.id
      await tx
        .update(emissionSummaries)
        .set({ proposal, version: row.version + 1 })
        .where(eq(emissionSummaries.id, row.id))
    }
    await tx.insert(emissionSummaryEvents).values({
      summaryId,
      actorId: userId,
      action: 'drafted',
      details: {
        language,
        revision: revision !== undefined,
        provider: result.model.provider,
        model: result.model.label,
      },
    })
    return { saved: true as const }
  })
}

async function lockRow(tx: Transaction, companyId: string, year: number) {
  const [row] = await tx.select().from(emissionSummaries).where(ofYear(companyId, year)).for('update')
  return row as Row | undefined
}

type Who = { companyId: string; userId: string; year: number; version: number }
type Change = {
  set: Partial<typeof emissionSummaries.$inferInsert>
  action: string
  details?: Record<string, unknown>
}

/**
 * Changes a summary under its row lock, if it's still the version the person
 * saw. The text then needs a review again, unless the change says otherwise.
 */
async function changeSummary(
  db: Database,
  { companyId, userId, year, version }: Who,
  change: (row: Row) => Change | Refused,
): Promise<{ saved: true } | Refused> {
  return db.transaction(async (tx) => {
    const row = await lockRow(tx, companyId, year)
    if (!row) return noSummary
    if (row.version !== version) return changedMeanwhile
    const result = change(row)
    if ('refused' in result) return result
    await tx
      .update(emissionSummaries)
      .set({
        approvedAt: null,
        approvedBy: null,
        updatedAt: sql`now()`,
        updatedBy: userId,
        ...result.set,
        version: row.version + 1,
      })
      .where(eq(emissionSummaries.id, row.id))
    await tx
      .insert(emissionSummaryEvents)
      .values({ summaryId: row.id, actorId: userId, action: result.action, details: result.details ?? {} })
    return { saved: true as const }
  })
}

const noProposal = refuse(409, 'no_draft', 'There is no new draft to use.')

export const useProposal = (db: Database, who: Who) =>
  changeSummary(db, who, ({ proposal }) =>
    proposal ? { set: { ...proposal, changedFacts: [], proposal: null }, action: 'draft_used' } : noProposal,
  )

/** Keeps the text exactly as it is, approval and "last edited by" included */
export const declineProposal = (db: Database, who: Who) =>
  changeSummary(db, who, (row) =>
    row.proposal
      ? {
          set: {
            proposal: null,
            approvedAt: row.approvedAt,
            approvedBy: row.approvedBy,
            updatedAt: row.updatedAt,
            updatedBy: row.updatedBy,
          },
          action: 'draft_declined',
        }
      : noProposal,
  )

export const editSummary = (db: Database, { paragraphs: edited, ...who }: Who & { paragraphs: DraftParagraph[] }) =>
  changeSummary(db, who, (row) => {
    const paragraphs = edited.map(({ text, sources }) => ({ text: clean(text), sources }))
    if (paragraphs.some(({ text }) => text === '')) {
      return refuse(400, 'empty_paragraph', "A paragraph can't be empty. Write something or remove it.")
    }
    const figures = new Set(row.facts.filter((fact) => fact.kind === 'figure').map((fact) => fact.id))
    const known = new Set(row.facts.map((fact) => fact.id))
    const unknown = paragraphs.flatMap(({ text }) => placeholdersIn(text)).find((id) => !figures.has(id))
    if (unknown !== undefined) {
      return refuse(400, 'unknown_figure', `{{${unknown}}} isn't one of this summary's figures.`)
    }
    return {
      set: {
        paragraphs: paragraphs.map(({ text, sources }) => ({
          text,
          // A figure someone adds is a source too
          sources: [...new Set([...sources, ...placeholdersIn(text)])].filter((id) => known.has(id)),
        })),
        missing: [],
        changedFacts: [],
      },
      action: 'edited',
    }
  })

/**
 * Fills the text with the year's current figures. Its words stay the same, so
 * facts that changed in words (the largest source, "lower") are highlighted.
 */
export async function updateFigures(db: Database, who: Who): Promise<{ saved: true } | Refused> {
  const { data } = await readSummaryData(db, who.companyId, who.year)
  if (!data) return noVerifiedEntries
  const current = fingerprint(data, who.year)

  return changeSummary(db, who, (row) => {
    const facts = summaryFacts(data, who.year, row.language)
    const figures = new Set(facts.filter((fact) => fact.kind === 'figure').map((fact) => fact.id))
    const gone = row.paragraphs.flatMap(({ text }) => placeholdersIn(text)).find((id) => !figures.has(id))
    if (gone !== undefined) {
      const label = row.facts.find((fact) => fact.id === gone)?.label ?? gone
      return refuse(
        409,
        'figure_gone',
        `This figure no longer exists: "${label}". Take it out of the text first, or write a new draft.`,
      )
    }
    const words = (list: Fact[]) => new Map(list.flatMap((fact) => (fact.kind === 'text' ? [[fact.label, fact.value]] : [])))
    const [old, next] = [words(row.facts), words(facts)]
    const changed = [...new Set([...old.keys(), ...next.keys()])].filter((label) => old.get(label) !== next.get(label))
    return {
      set: { facts, fingerprint: current, changedFacts: [...new Set([...row.changedFacts, ...changed])] },
      action: 'figures_updated',
    }
  })
}

/** @param confirmed the keys of the highlighted points someone has ticked: every one is needed */
export async function approveSummary(
  db: Database,
  { confirmed, ...who }: Who & { confirmed: string[] },
): Promise<{ saved: true } | Refused> {
  const { data } = await readSummaryData(db, who.companyId, who.year)
  const current = data ? fingerprint(data, who.year) : null

  return changeSummary(db, who, (row) => {
    if (row.proposal) return refuse(409, 'draft_waiting', 'Use the new draft or keep your text first.')
    if (row.fingerprint !== current) {
      return refuse(409, 'figures_changed', 'The figures have changed. Update them or write a new draft first.')
    }
    const ticked = new Set(confirmed)
    const highlights = highlightsOf(row, row.changedFacts)
    if (highlights.some((highlight) => !ticked.has(highlight.key))) {
      return refuse(409, 'not_confirmed', 'Fix or check every highlighted point first.')
    }
    return {
      set: {
        approvedAt: new Date(),
        approvedBy: who.userId,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
      },
      action: 'approved',
      details: { confirmed: highlights.length },
    }
  })
}

/*
  History, newest first. Keyset cursor: the time as Postgres prints it
  (microseconds; a JS Date would lose them) and the id.
*/
const HISTORY_PAGE = 20
const CURSOR = /^(\d{4}-\d{2}-\d{2} [\d:.]+\+00)_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/

/** null: the cursor isn't one of ours */
export async function summaryHistory(db: Database, companyId: string, year: number, cursor?: string) {
  const after = cursor ? Buffer.from(cursor, 'base64url').toString('utf8').match(CURSOR) : null
  if (cursor && !after) return null
  const { rows } = await db.execute<{
    id: string
    action: string
    details: Record<string, unknown>
    created_at: Date | string
    at: string
    actor_name: string | null
  }>(sql`
    select e.id, e.action, e.details, e.created_at, (e.created_at at time zone 'UTC')::text || '+00' as at,
           u.name as actor_name
      from ${emissionSummaryEvents} e
      join ${emissionSummaries} s on s.id = e.summary_id
      left join ${users} u on u.id = e.actor_id
     where s.organization_id = ${companyId} and s.year = ${year}
       ${after ? sql`and (e.created_at, e.id) < (${after[1]}::timestamptz, ${after[2]}::uuid)` : sql``}
     order by e.created_at desc, e.id desc
     limit ${HISTORY_PAGE + 1}`)
  const page = rows.slice(0, HISTORY_PAGE)
  const last = page.at(-1)
  return {
    items: page.map((row) => ({
      id: row.id,
      action: row.action,
      details: row.details,
      createdAt: new Date(row.created_at).toISOString(),
      actor: row.actor_name,
    })),
    nextCursor: rows.length > HISTORY_PAGE && last ? Buffer.from(`${last.at}_${last.id}`).toString('base64url') : null,
  }
}
