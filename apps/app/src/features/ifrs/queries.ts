import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { AiProviderId } from '@hub/shared/ai'
import {
  hasAnswers,
  type IfrsAnswer,
  type IfrsAnswers,
  type IfrsReliefUse,
  type IfrsReportType,
  type IfrsSection,
  type IfrsSetup,
  type NsrfGroup,
} from '@hub/shared/ifrs'
import { ApiRequestError, api } from '@/lib/api'
import { reportHistoryQueryOptions, type Person } from '../reports/queries'
import type { Fact, Highlight, Paragraph } from '../summaries/queries'
import type { ReportChanges } from '../reports/use-autosave'

/*
  IFRS S1 and S2 reports (/api/v1/reports/ifrs): the company's list, one
  report with its sections, and every change to it. The report page's
  autosave and section actions update the cached report themselves, so
  nothing jumps while people work; the list is refreshed when they leave.
*/

export type IfrsListItem = {
  year: number
  periodStart: string
  periodEnd: string
  type: IfrsReportType
  sections: { approved: number; total: number }
  updatedAt: string
  updatedBy: Person
}

export type IfrsList = { financialYearEndMonth: number | null; items: IfrsListItem[] }

export type IfrsAiDraft = {
  /** Figures as placeholders ({{F1}}), filled in from facts */
  paragraphs: Paragraph[]
  facts: Fact[]
  /** What the AI said the answers don't give */
  missing: string[]
  /** "Change with AI" */
  revision: boolean
  model: string
  draftedAt: string
  draftedBy: Person
  /** Waiting for "Use this" or "Keep mine"; false: the text came from it */
  waiting: boolean
  /** Points to check before using it (only while waiting) */
  highlights: Highlight[]
}

export type IfrsSectionRow = {
  id: string
  text: string
  textVersion: number
  version: number
  assignee: Person
  approvedAt: string | null
  approvedBy: Person
  needsCheck: boolean
  /** Greenhouse gas section: figures that changed since its text was drafted or approved */
  figuresChanged: string[]
  aiDraft: IfrsAiDraft | null
  updatedAt: string
  updatedBy: Person
}

export type IfrsReport = IfrsSetup & {
  year: number
  periodStart: string
  periodEnd: string
  listVersion: string
  answers: IfrsAnswers
  sections: IfrsSectionRow[]
  people: { id: string; name: string }[]
  /** The financial year's emissions from verified entries (Scope 2 location-based) */
  figures: { facts: Fact[]; verified: number; pending: number }
  /** Who gets the data when someone drafts with AI; null: AI is off */
  aiProvider: AiProviderId | null
  updatedAt: string
  updatedBy: Person
}

export type SectionUpdate = Partial<IfrsSectionRow> & { id: string }

const listKey = (companyId: string) => ['company', companyId, 'ifrs'] as const
export const reportKey = (companyId: string, year: number) => ['company', companyId, 'ifrs', year] as const
const path = (year: number) => `/reports/ifrs/${year}`

export const ifrsListQueryOptions = (companyId: string) =>
  queryOptions({ queryKey: listKey(companyId), queryFn: () => api<IfrsList>('/reports/ifrs') })

export const ifrsReportQueryOptions = (companyId: string, year: number) =>
  queryOptions({
    queryKey: reportKey(companyId, year),
    queryFn: () => api<IfrsReport>(path(year)),
    // The page holds what people type; don't refetch underneath it while they work
    refetchOnWindowFocus: false,
  })

export const ifrsHistoryQueryOptions = (companyId: string, year: number) =>
  reportHistoryQueryOptions(reportKey(companyId, year), path(year))

/** A section as stored, or an empty one (rows only exist once something happened in a section) */
export function sectionRow(report: IfrsReport, id: string): IfrsSectionRow {
  return (
    report.sections.find((section) => section.id === id) ?? {
      id,
      text: '',
      textVersion: 0,
      version: 0,
      assignee: null,
      approvedAt: null,
      approvedBy: null,
      needsCheck: false,
      figuresChanged: [],
      aiDraft: null,
      updatedAt: report.updatedAt,
      updatedBy: null,
    }
  )
}

/** Changes from an API answer into the cached report */
export function updateCachedReport(
  queryClient: QueryClient,
  companyId: string,
  year: number,
  { sections = [], ...report }: Partial<Omit<IfrsReport, 'sections'>> & { sections?: SectionUpdate[] },
) {
  queryClient.setQueryData<IfrsReport>(reportKey(companyId, year), (current) => {
    if (!current) return current
    const next = { ...current, ...report }
    if (sections.length > 0) {
      const rows = new Map(current.sections.map((row) => [row.id, row]))
      for (const update of sections) rows.set(update.id, { ...sectionRow(current, update.id), ...update })
      next.sections = [...rows.values()]
    }
    return next
  })
  void queryClient.invalidateQueries({ queryKey: [...reportKey(companyId, year), 'history'] })
}

/* ---------- Answers (autosave) ---------- */

export type AnswersSaved = {
  updatedAt: string
  updatedBy: Person
  sections: { id: string; version: number; needsCheck: boolean }[]
}

export const saveIfrsAnswers = (
  year: number,
  changes: ReportChanges<IfrsAnswer>,
  { keepalive = false } = {},
): Promise<AnswersSaved | undefined> =>
  keepalive
    ? // Leaving the page: the browser finishes this request even after the page is gone
      fetch(`/api/v1${path(year)}/answers`, {
        method: 'PATCH',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: changes.answers }),
      }).then(() => undefined)
    : api<AnswersSaved>(`${path(year)}/answers`, { method: 'PATCH', json: { answers: changes.answers } })

export function applyIfrsAnswers(
  queryClient: QueryClient,
  companyId: string,
  year: number,
  changes: ReportChanges<IfrsAnswer>,
  saved?: AnswersSaved,
) {
  const current = queryClient.getQueryData<IfrsReport>(reportKey(companyId, year))
  if (!current) return
  const answers = { ...current.answers }
  for (const [key, value] of Object.entries(changes.answers ?? {})) {
    if (value === null) delete answers[key]
    else answers[key] = value
  }
  updateCachedReport(queryClient, companyId, year, {
    answers,
    ...(saved ? { updatedAt: saved.updatedAt, updatedBy: saved.updatedBy, sections: saved.sections } : {}),
  })
}

/* ---------- Section text ---------- */

export type TextSaved = { updatedAt: string; updatedBy: Person; textVersion: number; version: number; needsCheck: boolean }

/** Someone else saved the section's text since this person's version: their text, to choose from */
export class TextConflict extends Error {
  readonly current: { text: string; textVersion: number; version: number }
  constructor(current: TextConflict['current']) {
    super('Someone else changed this text meanwhile.')
    this.name = 'TextConflict'
    this.current = current
  }
}

export async function saveSectionText(
  year: number,
  sectionId: string,
  body: { text: string; textVersion: number },
  { keepalive = false } = {},
): Promise<TextSaved | undefined> {
  const url = `/api/v1${path(year)}/sections/${sectionId}/text`
  const init = { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  // Leaving the page: the browser finishes this request even after the page is gone
  if (keepalive) return fetch(url, { ...init, keepalive: true }).then(() => undefined)
  try {
    return await api<TextSaved>(`${path(year)}/sections/${sectionId}/text`, { method: 'PUT', json: body })
  } catch (error) {
    if (!(error instanceof ApiRequestError) || error.code !== 'section_changed') throw error
    // The 409 carries the current text; read it again for the choice (api() keeps only the message)
    const report = await api<IfrsReport>(path(year))
    const row = sectionRow(report, sectionId)
    throw new TextConflict({ text: row.text, textVersion: row.textVersion, version: row.version })
  }
}

/* ---------- One-click actions ---------- */

export function useAssignSection(companyId: string, year: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ sectionId, userId }: { sectionId: string; userId: string | null }) =>
      api<{ updatedAt: string; updatedBy: Person; assignee: Person }>(`${path(year)}/sections/${sectionId}/assignee`, {
        method: 'PUT',
        json: { userId },
      }),
    onSuccess: ({ updatedAt, updatedBy, assignee }, { sectionId }) =>
      updateCachedReport(queryClient, companyId, year, { updatedAt, updatedBy, sections: [{ id: sectionId, assignee }] }),
  })
}

export function useApproveSection(companyId: string, year: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ sectionId, version }: { sectionId: string; version: number }) =>
      api<{ updatedAt: string; updatedBy: Person; approvedAt: string; version: number }>(
        `${path(year)}/sections/${sectionId}/approve`,
        { method: 'POST', json: { version } },
      ),
    onSuccess: ({ updatedAt, updatedBy, approvedAt, version }, { sectionId }) =>
      updateCachedReport(queryClient, companyId, year, {
        updatedAt,
        updatedBy,
        sections: [{ id: sectionId, approvedAt, approvedBy: updatedBy, needsCheck: false, version }],
      }),
  })
}

/* ---------- AI drafts ---------- */

export const sectionPreviewQueryOptions = (companyId: string, year: number, sectionId: string) =>
  queryOptions({
    queryKey: [...reportKey(companyId, year), 'preview', sectionId],
    queryFn: () => api<{ facts: Fact[] }>(`${path(year)}/sections/${sectionId}/draft/preview`),
    // Always what would be sent now
    staleTime: 0,
    gcTime: 0,
  })

export type AiAction =
  | { type: 'draft'; sectionId: string; request?: string }
  | { type: 'use'; sectionId: string; textVersion: number; confirmed: string[] }
  | { type: 'decline'; sectionId: string }

/** The AI endpoints answer with the whole report, which replaces the cached one */
export function useAiDraft(companyId: string, year: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (action: AiAction) => runAiAction(year, action),
    onSuccess: (report) => setReport(queryClient, companyId, report),
  })
}

export function runAiAction(year: number, action: AiAction) {
  const url = `${path(year)}/sections/${action.sectionId}/draft`
  if (action.type === 'draft') return api<IfrsReport>(url, { method: 'POST', json: action.request ? { request: action.request } : {} })
  if (action.type === 'use') {
    return api<IfrsReport>(`${url}/use`, { method: 'POST', json: { textVersion: action.textVersion, confirmed: action.confirmed } })
  }
  return api<IfrsReport>(`${url}/decline`, { method: 'POST' })
}

/**
 * The empty sections (no text, no waiting draft), split into those "Draft empty
 * sections" would write now and those with nothing to write from yet (no answer;
 * the greenhouse gas section also counts with verified entries alone)
 */
export function sectionsToDraft(report: IfrsReport, sections: IfrsSection[], answers: IfrsAnswers) {
  const empty = sections.filter((section) => {
    const row = sectionRow(report, section.id)
    return row.text.trim() === '' && !row.aiDraft?.waiting
  })
  const canDraft = (section: IfrsSection) =>
    hasAnswers(section, { setup: report, answers }) || (section.id === 'emissions' && report.figures.verified > 0)
  return { ready: empty.filter(canDraft), unanswered: empty.filter((section) => !canDraft(section)) }
}

export function setReport(queryClient: QueryClient, companyId: string, report: IfrsReport) {
  queryClient.setQueryData(reportKey(companyId, report.year), report)
  void queryClient.invalidateQueries({ queryKey: [...reportKey(companyId, report.year), 'history'] })
}

export type SetupInput = { type: IfrsReportType; nsrfGroup: NsrfGroup; firstReport: boolean; reliefs: IfrsReliefUse[] }

export function useCreateReport(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: SetupInput & { year: number; financialYearEndMonth?: number }) =>
      api<{ year: number }>('/reports/ifrs', { method: 'POST', json: body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: listKey(companyId), exact: true })
      // The first report may have set the company's financial year end
      void queryClient.invalidateQueries({ queryKey: ['company', companyId, 'settings'] })
    },
  })
}

export function useChangeSettings(companyId: string, year: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes: Partial<SetupInput>) =>
      api<{ updatedAt: string; updatedBy: Person; checkAgain: string[] }>(`${path(year)}/settings`, {
        method: 'PATCH',
        json: changes,
      }),
    // Settings change which questions are asked and the sections' versions: read the report again
    onSuccess: () => queryClient.invalidateQueries({ queryKey: reportKey(companyId, year) }),
  })
}

export function useDeleteReport(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (year: number) => api<void>(path(year), { method: 'DELETE' }),
    onSuccess: (_, year) => {
      queryClient.removeQueries({ queryKey: reportKey(companyId, year) })
      void queryClient.invalidateQueries({ queryKey: listKey(companyId), exact: true })
    },
  })
}

/** After working in a report: the list's counts and "last edited" are out of date */
export const forgetIfrsList = (queryClient: QueryClient, companyId: string) =>
  queryClient.invalidateQueries({ queryKey: listKey(companyId), exact: true })
