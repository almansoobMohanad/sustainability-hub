import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ElectricityRegion, FactorOrigin, GridRegion } from '@hub/shared/factors'
import { formatFactor, perUnit } from './format'
import type { Scope } from './queries'
import { api } from '@/lib/api'

/*
  The company's own sources and factors, and its electricity grid
  (/api/v1/company/own-sources, .../sources/{id}/factors, .../electricity).

  Keys start with ['company', id, 'sources'], so every change below refreshes
  the source lists, the factors and the history together. Existing entries
  never change when a factor does, so only renaming (their source's name) and
  the electricity grid refresh them.
*/

type Person = { id: string; name: string } | null

const sourcesKey = (companyId: string) => ['company', companyId, 'sources'] as const

/** An own source the company no longer tracks. With entries it can be restored, but not deleted */
export type ArchivedSource = { id: string; scope: Scope; category: string; name: string; unit: string; used: boolean }

export const archivedSourcesQueryOptions = (companyId: string) =>
  queryOptions({
    queryKey: [...sourcesKey(companyId), 'archived'],
    queryFn: () => api<{ sources: ArchivedSource[] }>('/company/own-sources/archived'),
    select: (data) => data.sources,
  })

/** The categories and units the company's own sources use, for the suggestions of the next one */
export const ownSourceNamesQueryOptions = (companyId: string) =>
  queryOptions({
    queryKey: [...sourcesKey(companyId), 'names'],
    queryFn: () => api<{ categories: { scope: Scope; category: string }[]; units: string[] }>('/company/own-sources/names'),
  })

export type OwnValue = {
  id: string
  unit: string
  year: number
  kgCo2ePerUnit: number
  reference: string
  notes: string | null
  updatedAt: string
  updatedBy: Person
}

export type SourceFactors = {
  source: { id: string; scope: Scope; category: string; name: string; own: boolean; tracked: boolean }
  units: string[]
  values: OwnValue[]
  builtIn: { unit: string; year: number; kgCo2ePerUnit: number; origin: FactorOrigin }[]
}

export const sourceFactorsQueryOptions = (companyId: string, sourceId: string) =>
  queryOptions({
    queryKey: [...sourcesKey(companyId), 'factors', sourceId],
    queryFn: () => api<SourceFactors>(`/company/sources/${sourceId}/factors`),
  })

export type FactorEvent = {
  id: string
  action: string
  actor: Person
  details: Record<string, unknown>
  createdAt: string
}

export const factorHistoryQueryOptions = (companyId: string, sourceId: string) =>
  infiniteQueryOptions({
    queryKey: [...sourcesKey(companyId), 'factor-history', sourceId],
    queryFn: ({ pageParam, signal }) =>
      api<{ items: FactorEvent[]; nextCursor: string | null }>(
        `/company/sources/${sourceId}/factors/history${pageParam ? `?cursor=${pageParam}` : ''}`,
        { signal },
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })

function useRefreshSources(companyId: string) {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: sourcesKey(companyId) })
}

export type ValueInput = { year: number; kgCo2ePerUnit: number; reference: string; notes: string | null }
/** More years with the same reference and notes, saved together with `value` */
export type OtherYears = { year: number; kgCo2ePerUnit: number }[] | undefined
export type NewOwnSource = { scope: Scope; category: string; name: string; unit: string; value: ValueInput; otherYears: OtherYears }

export function useCreateOwnSource(companyId: string) {
  const refresh = useRefreshSources(companyId)
  return useMutation({
    mutationFn: (source: NewOwnSource) => api<{ id: string }>('/company/own-sources', { method: 'POST', json: source }),
    onSettled: refresh,
  })
}

export function useRenameOwnSource(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...names }: { id: string; category: string; name: string }) =>
      api<{ id: string }>(`/company/own-sources/${id}`, { method: 'PATCH', json: names }),
    // Entries and the dashboard show the name too
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['company', companyId] }),
  })
}

export function useDeleteOwnSource(companyId: string) {
  const refresh = useRefreshSources(companyId)
  return useMutation({
    mutationFn: (id: string) => api<void>(`/company/own-sources/${id}`, { method: 'DELETE' }),
    onSettled: refresh,
  })
}

/** Adds the values of a unit (one or several years), or replaces the ones that are there */
export function useSetOwnValue(companyId: string, sourceId: string) {
  const refresh = useRefreshSources(companyId)
  return useMutation({
    mutationFn: ({ value, otherYears, unit }: { value: ValueInput; otherYears?: OtherYears; unit: string }) =>
      api<{ changed: boolean; saved: number }>(`/company/sources/${sourceId}/factors`, {
        method: 'PUT',
        json: { unit, ...value, otherYears },
      }),
    onSettled: refresh,
  })
}

export function useRemoveOwnValue(companyId: string, sourceId: string) {
  const refresh = useRefreshSources(companyId)
  return useMutation({
    mutationFn: (factorId: string) =>
      api<void>(`/company/sources/${sourceId}/factors/${factorId}`, { method: 'DELETE' }),
    onSettled: refresh,
  })
}

/* The electricity grid (Admins) */

export type ElectricityPreview = {
  region: ElectricityRegion
  currentRegion: string | null
  /** Entries recorded with other grids' built-in factors; the amounts leave out rejected entries */
  grids: {
    region: GridRegion
    source: string
    entries: number
    verified: number
    kwh: number
    currentKg: number
    newKg: number
  }[]
  startsTracking: boolean
  stopsTrackingUk: boolean
  requireVerification: boolean
  /** Everything shown, as one value: the server applies the change only if it's still the same */
  token: string
}

export const electricityPreviewQueryOptions = (companyId: string, region: ElectricityRegion) =>
  queryOptions({
    queryKey: ['company', companyId, 'electricity', region],
    queryFn: () => api<ElectricityPreview>(`/company/electricity?region=${region}`),
    // Always fresh when the dialog opens, and the numbers never change while someone reads them
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

export function useChangeElectricity(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (change: { region: ElectricityRegion; move: GridRegion[]; token: string }) =>
      api<{ moved: number; reopened: number }>('/company/electricity', { method: 'POST', json: change }),
    // Settings, sources, entries and totals all change (the preview too, so a refused change shows the new numbers)
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['company', companyId] }),
  })
}

type LoggedValue = { kgCo2ePerUnit?: unknown; reference?: unknown; notes?: unknown }

/** One line of a source's history, after the person's name: "changed the 2024 factor from 0.5 to 0.6 kg CO2e per kWh" */
export function describeFactorEvent({ action, details }: FactorEvent) {
  const { unit, year } = details
  const from = (details.from ?? {}) as LoggedValue
  const to = (details.to ?? {}) as LoggedValue
  const per = typeof unit === 'string' ? ` ${perUnit(unit)}` : ''
  const amount = (value: LoggedValue) =>
    typeof value.kgCo2ePerUnit === 'number' ? formatFactor(value.kgCo2ePerUnit) : 'unknown'
  const reference = (value: LoggedValue) => (typeof value.reference === 'string' ? value.reference : 'none')

  switch (action) {
    case 'source_added':
      return 'added this source'
    case 'source_renamed':
      return `renamed it from "${String(details.from)}" to "${String(details.to)}"`
    case 'factor_added':
      return `added the ${year} factor: ${amount(to)}${per} (${reference(to)})`
    case 'factor_removed':
      return `removed the ${year} factor: ${amount(from)}${per} (${reference(from)})`
    case 'factor_changed': {
      const changes = [
        from.kgCo2ePerUnit !== to.kgCo2ePerUnit ? `${amount(from)} to ${amount(to)}${per}` : null,
        from.reference !== to.reference ? `reference "${reference(from)}" to "${reference(to)}"` : null,
        from.notes !== to.notes ? 'notes' : null,
      ].filter(Boolean)
      return `changed the ${year} factor: ${changes.join(', ')}`
    }
    default:
      return 'made a change'
  }
}
