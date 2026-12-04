import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { AiProviderId } from '@hub/shared/ai'
import type { SummaryLanguage, SummaryStatus } from '@hub/shared/summaries'
import { emissionKeys } from '@/features/emissions/queries'
import { ApiRequestError, api } from '@/lib/api'

/*
  The written emissions summary of one year (API: routes/summaries.ts). Every
  change answers with the new state, which replaces the cached one. Its keys
  start with the emissions ones, so verifying or changing entries reloads it
  (its figures may have changed).
*/

export type Fact = { id: string; label: string; kind: 'figure' | 'text'; value: string }
export type Paragraph = { text: string; sources: string[] }
export type Highlight = { key: string; paragraph: number | null; code: string; detail: string }

export type SummaryText = {
  language: SummaryLanguage
  paragraphs: Paragraph[]
  facts: Fact[]
  missing: string[]
  highlights: Highlight[]
}

export type Summary = SummaryText & {
  status: SummaryStatus
  version: number
  updatedAt: string
  updatedBy: string | null
  approvedAt: string | null
  approvedBy: string | null
}

export type SummaryPage = {
  year: number
  verifiedEntries: number
  pendingEntries: number
  /** Who gets the data when someone drafts; null: AI is off, or you can't use it */
  aiProvider: AiProviderId | null
  /** Members only get an approved one */
  summary: Summary | null
  proposal: SummaryText | null
}

export type SummaryEvent = {
  id: string
  action: string
  details: Record<string, unknown>
  createdAt: string
  actor: string | null
}

const path = (year: number) => `/emissions-summaries/${year}`
const pageKey = (companyId: string, year: number) => [...emissionKeys.all(companyId), 'written-summary', year]

export const writtenSummaryQueryOptions = (companyId: string, year: number) =>
  queryOptions({
    queryKey: pageKey(companyId, year),
    queryFn: () => api<SummaryPage>(path(year)),
  })

/** Exactly what a draft would send; always fresh, because people decide based on it */
export const summaryPreviewQueryOptions = (companyId: string, year: number, language: SummaryLanguage) =>
  queryOptions({
    queryKey: [...pageKey(companyId, year), 'preview', language],
    queryFn: () => api<{ facts: Fact[] }>(`${path(year)}/preview?language=${language}`),
    staleTime: 0,
    gcTime: 0,
  })

export const summaryHistoryQueryOptions = (companyId: string, year: number) =>
  infiniteQueryOptions({
    queryKey: [...pageKey(companyId, year), 'history'],
    queryFn: ({ pageParam }) =>
      api<{ items: SummaryEvent[]; nextCursor: string | null }>(
        `${path(year)}/history${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

export type SummaryChange =
  | { type: 'draft'; language: SummaryLanguage; request?: string }
  | { type: 'use' | 'decline' | 'figures'; version: number }
  | { type: 'edit'; version: number; paragraphs: Paragraph[] }
  | { type: 'approve'; version: number; confirmed: string[] }

function send(year: number, change: SummaryChange) {
  const { type, ...json } = change
  const base = path(year)
  switch (type) {
    case 'draft':
      return api<SummaryPage>(`${base}/draft`, { method: 'POST', json })
    case 'use':
    case 'decline':
      return api<SummaryPage>(`${base}/draft/${type}`, { method: 'POST', json })
    case 'edit':
      return api<SummaryPage>(base, { method: 'PUT', json })
    case 'figures':
    case 'approve':
      return api<SummaryPage>(`${base}/${type}`, { method: 'POST', json })
  }
}

export function useChangeSummary(companyId: string, year: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (change: SummaryChange) => send(year, change),
    onSuccess: (page) => {
      queryClient.setQueryData(pageKey(companyId, year), page)
      void queryClient.invalidateQueries({ queryKey: [...pageKey(companyId, year), 'history'] })
    },
    onError: (error) => {
      // Someone else was faster, or the figures changed: show how it is now
      if (error instanceof ApiRequestError && (error.status === 409 || error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: pageKey(companyId, year) })
      }
    },
    onSettled: (_page, _error, change) => {
      // A draft uses the month's AI allowance or limit
      if (change.type === 'draft') void queryClient.invalidateQueries({ queryKey: ['company', companyId, 'ai'] })
    },
  })
}
