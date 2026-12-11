import { infiniteQueryOptions, keepPreviousData, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { InitiativeInput, InitiativeStatus } from '@hub/shared/initiatives'
import { targetsKey } from '@/features/targets/queries'
import { api } from '@/lib/api'

/*
  Reduction initiatives (/api/v1/initiatives). Keys start with
  ['company', id, 'initiatives']; every change also refreshes the targets,
  whose plans count the initiatives.
*/

type Person = { id: string; name: string } | null
export type Assignee = { id: string; name: string; image: string | null }

export type InitiativeListItem = {
  id: string
  title: string
  scope: 1 | 2 | 3
  kgPerYear: number
  startYear: number
  status: InitiativeStatus
  progress: number
  /** How many sources it's linked to */
  sources: number
  assignees: Assignee[]
  updatedAt: string
}

export type Initiative = {
  id: string
  title: string
  description: string | null
  scope: 1 | 2 | 3
  kgPerYear: number
  startYear: number
  status: InitiativeStatus
  progress: number
  revision: number
  assignees: Assignee[]
  sources: { id: string; category: string; name: string }[]
  /** The current targets it counts toward */
  targets: { id: string; name: string }[]
  createdAt: string
  createdBy: Person
  updatedAt: string
  updatedBy: Person
}

export type InitiativeEvent = {
  id: string
  action: 'created' | 'updated' | 'progress' | 'deleted'
  actor: Person
  createdAt: string
  details: Record<string, unknown>
}

/** The list's filters ('current' = all but cancelled) */
export type InitiativeFilters = { status: 'current' | InitiativeStatus; scope: 1 | 2 | 3 | null; mine: boolean }

type ListPage = {
  items: InitiativeListItem[]
  nextCursor: string | null
  counts: Record<InitiativeStatus, number> | null
}

const initiativesKey = (companyId: string) => ['company', companyId, 'initiatives'] as const

export const initiativesQueryOptions = (companyId: string, filters: InitiativeFilters) =>
  infiniteQueryOptions({
    queryKey: [...initiativesKey(companyId), 'list', filters],
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ status: filters.status })
      if (filters.scope) params.set('scope', String(filters.scope))
      if (filters.mine) params.set('mine', 'true')
      if (pageParam) params.set('cursor', pageParam)
      return api<ListPage>(`/initiatives?${params}`, { signal })
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // Another filter keeps the list on screen while it loads
    placeholderData: keepPreviousData,
  })

export const initiativeQueryOptions = (companyId: string, id: string) =>
  queryOptions({
    queryKey: [...initiativesKey(companyId), 'one', id],
    queryFn: ({ signal }) => api<Initiative>(`/initiatives/${id}`, { signal }),
  })

export const initiativePeopleQueryOptions = (companyId: string) =>
  queryOptions({
    queryKey: [...initiativesKey(companyId), 'people'],
    queryFn: ({ signal }) => api<{ people: Assignee[] }>('/initiatives/people', { signal }),
  })

export const initiativeHistoryQueryOptions = (companyId: string, id: string) =>
  infiniteQueryOptions({
    queryKey: [...initiativesKey(companyId), 'history', id],
    queryFn: ({ pageParam, signal }) =>
      api<{ items: InitiativeEvent[]; nextCursor: string | null }>(
        `/initiatives/${id}/history${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

function useInitiativesMutation<V, R>(companyId: string, request: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: initiativesKey(companyId) }),
        queryClient.invalidateQueries({ queryKey: targetsKey(companyId) }),
      ]),
  })
}

export const useSaveInitiative = (companyId: string) =>
  useInitiativesMutation(companyId, ({ id, ...body }: InitiativeInput & { id?: string; revision?: number }) =>
    id
      ? api<Initiative>(`/initiatives/${id}`, { method: 'PATCH', json: body })
      : api<Initiative>('/initiatives', { method: 'POST', json: body }),
  )

export const useUpdateProgress = (companyId: string) =>
  useInitiativesMutation(
    companyId,
    ({ id, ...body }: { id: string; revision: number; status: InitiativeStatus; progress: number; note: string | null }) =>
      api<Initiative>(`/initiatives/${id}/progress`, { method: 'POST', json: body }),
  )

export const useDeleteInitiative = (companyId: string) =>
  useInitiativesMutation(companyId, (id: string) => api<{ deleted: true }>(`/initiatives/${id}`, { method: 'DELETE' }))
