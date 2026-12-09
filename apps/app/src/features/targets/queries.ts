import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { Milestone, TargetInput, TargetKind, TargetPreset, TargetStatus, TrendOutlook } from '@hub/shared/targets'
import { api } from '@/lib/api'

/*
  Reduction targets and business metrics (/api/v1/targets, /api/v1/business-metrics).
  One request brings every target with its progress (a company keeps at most
  30) and the metrics. Keys start with ['company', id, 'targets'], so every
  change refreshes the list, the detail pages and the history together.
*/

type Person = { id: string; name: string } | null

export type DataGap = { sourceId: string; name: string; category: string; months: number; baseMonths: number }

export type YearProgress = {
  year: number
  kg: number
  entries: number
  pending: number
  metricValue: number | null
  value: number | null
  reductionPercent: number | null
  plannedPercent: number
  plannedValue: number
  onTrack: boolean | null
  gaps: DataGap[]
  moreGaps: number
}

export type TargetProgress = {
  base: {
    kg: number
    metricValue: number | null
    value: number
    currentKg: number
    currentMetricValue: number | null
    entries: number
    pending: number
    changed: boolean
  }
  targetValue: number
  years: YearProgress[]
  latest: { year: number; value: number; reductionPercent: number } | null
  status: TargetStatus
  soFar: { year: number; months: number[]; kg: number; pending: number; previousKg: number | null; plannedValue: number } | null
  estimate: {
    year: number
    months: number[]
    soFarKg: number
    kg: number | null
    value: number | null
    plannedValue: number
    reductionPercent: number | null
    onTrack: boolean | null
    problem: 'not_comparable' | 'metric_missing' | null
  } | null
  trend: {
    used: number[]
    leftOut: number[]
    line: {
      yearlyPercent: number
      points: TrendPoint[]
      atTarget: { value: number; low: number; high: number } | null
      outlook: TrendOutlook | null
      reachYear: number | null
    } | null
  }
}

export type TrendPoint = { year: number; value: number; low: number; high: number }

export type Target = {
  id: string
  name: string
  scopes: (1 | 2 | 3)[]
  kind: TargetKind
  metric: { id: string; name: string; unit: string } | null
  baseYear: number
  targetYear: number
  reductionPercent: number
  preset: TargetPreset
  milestones: Milestone[]
  notes: string | null
  revision: number
  baseSetAt: string
  baseSetBy: Person
  archivedAt: string | null
  archivedBy: Person
  createdAt: string
  createdBy: Person
  updatedAt: string
  updatedBy: Person
  progress: TargetProgress
}

export type Metric = { id: string; name: string; unit: string; values: { year: number; value: number }[]; targets: number }

export type TargetsData = { targets: Target[]; metrics: Metric[]; thisYear: number }

export type TargetEvent = {
  id: string
  action:
    | 'created'
    | 'updated'
    | 'rebased'
    | 'archived'
    | 'restored'
    | 'deleted'
    | 'metric_created'
    | 'metric_updated'
    | 'metric_deleted'
    | 'metric_values'
  actor: Person
  createdAt: string
  targetId: string | null
  details: Record<string, unknown>
}

const targetsKey = (companyId: string) => ['company', companyId, 'targets'] as const

export const targetsQueryOptions = (companyId: string) =>
  queryOptions({
    queryKey: [...targetsKey(companyId), 'all'],
    queryFn: ({ signal }) => api<TargetsData>('/targets', { signal }),
  })

export const baseYearsQueryOptions = (companyId: string, scopes: number[]) =>
  queryOptions({
    queryKey: [...targetsKey(companyId), 'base-years', scopes.join(',')],
    queryFn: ({ signal }) =>
      api<{ years: { year: number; kg: number; entries: number; pending: number }[] }>(
        `/targets/base-years?scopes=${scopes.join(',')}`,
        { signal },
      ),
    enabled: scopes.length > 0,
  })

export const targetHistoryQueryOptions = (companyId: string, targetId?: string) =>
  infiniteQueryOptions({
    queryKey: [...targetsKey(companyId), 'history', targetId ?? 'all'],
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams()
      if (targetId) query.set('targetId', targetId)
      if (pageParam) query.set('cursor', pageParam)
      return api<{ items: TargetEvent[]; nextCursor: string | null }>(`/targets/history?${query}`, { signal })
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

function useTargetsMutation<V, R>(companyId: string, request: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onSettled: () => queryClient.invalidateQueries({ queryKey: targetsKey(companyId) }),
  })
}

const json = (method: 'POST' | 'PUT' | 'PATCH', body: unknown) => ({ method, json: body })

export const useCreateTarget = (companyId: string) =>
  useTargetsMutation(companyId, (input: TargetInput) => api<Target>('/targets', json('POST', input)))

export const useUpdateTarget = (companyId: string) =>
  useTargetsMutation(companyId, ({ id, ...body }: TargetInput & { id: string; revision: number; reason: string | null }) =>
    api<Target>(`/targets/${id}`, json('PATCH', body)),
  )

export const useRebaseTarget = (companyId: string) =>
  useTargetsMutation(companyId, ({ id, ...body }: { id: string; revision: number; reason: string }) =>
    api<Target>(`/targets/${id}/rebase`, json('POST', body)),
  )

export const useArchiveTarget = (companyId: string) =>
  useTargetsMutation(companyId, ({ id, archive }: { id: string; archive: boolean }) =>
    api<Target>(`/targets/${id}/${archive ? 'archive' : 'restore'}`, { method: 'POST' }),
  )

export const useDeleteTarget = (companyId: string) =>
  useTargetsMutation(companyId, (id: string) => api<{ deleted: true }>(`/targets/${id}`, { method: 'DELETE' }))

export const useSaveMetric = (companyId: string) =>
  useTargetsMutation(companyId, ({ id, ...body }: { id?: string; name: string; unit: string }) =>
    id ? api<Metric>(`/business-metrics/${id}`, json('PATCH', body)) : api<Metric>('/business-metrics', json('POST', body)),
  )

export const useDeleteMetric = (companyId: string) =>
  useTargetsMutation(companyId, (id: string) => api<{ deleted: true }>(`/business-metrics/${id}`, { method: 'DELETE' }))

export const useMetricValues = (companyId: string) =>
  useTargetsMutation(companyId, ({ id, values }: { id: string; values: { year: number; value: number | null }[] }) =>
    api<Metric>(`/business-metrics/${id}/values`, json('PUT', { values })),
  )
