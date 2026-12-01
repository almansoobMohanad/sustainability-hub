import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { AiMode, AiProviderId, OwnKeyProvider } from '@hub/shared/ai'
import { api } from '@/lib/api'

/*
  The company's AI settings (API: routes/ai.ts). The API never returns a key,
  only its last four characters, and those only to Admins.
*/

export type OwnModel = { provider: OwnKeyProvider; id: string; label: string; tested: boolean }

export type AiSettings = {
  mode: AiMode
  /** Our AI; null when this server doesn't have it */
  hub: {
    provider: AiProviderId
    modelLabel: string
    paused: boolean
    allowanceUsd: number
    usedUsd: number
  } | null
  /** Own API keys; null when this server can't store them */
  own: {
    models: OwnModel[]
    model: string | null
    monthlyLimitUsd: number | null
    usedUsd: number
    key: {
      provider: OwnKeyProvider
      details: { lastFour: string; addedAt: string; addedBy: string | null } | null
    } | null
  } | null
  resetsAt: string
}

const aiSettingsKey = (companyId: string) => ['company', companyId, 'ai']

export const aiSettingsQueryOptions = (companyId: string) =>
  queryOptions({
    queryKey: aiSettingsKey(companyId),
    queryFn: () => api<AiSettings>('/ai/settings'),
  })

export type AiSettingsChanges = {
  mode?: AiMode
  agreed?: boolean
  model?: string
  monthlyLimitUsd?: number | null
}

export type NewKey = { provider: OwnKeyProvider; model: string; apiKey: string }

export function useUpdateAiSettings(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (changes: AiSettingsChanges) => api<AiSettings>('/ai/settings', { method: 'PATCH', json: changes }),
    onSuccess: (settings) => queryClient.setQueryData(aiSettingsKey(companyId), settings),
  })
}

/** Tests the key and saves it if it works. The person has just agreed to what is sent, and to whom. */
export function useSaveAiKey(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (key: NewKey) => api<AiSettings>('/ai/key', { method: 'PUT', json: { ...key, agreed: true } }),
    // What a mutation was called with stays in memory for a while; not a key
    gcTime: 0,
    onSuccess: (settings) => queryClient.setQueryData(aiSettingsKey(companyId), settings),
  })
}

export function useTestAiKey(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api<void>('/ai/key/test', { method: 'POST' }),
    // A test costs a little too
    onSettled: () => queryClient.invalidateQueries({ queryKey: aiSettingsKey(companyId) }),
  })
}

export function useRemoveAiKey(companyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api<AiSettings>('/ai/key', { method: 'DELETE' }),
    onSuccess: (settings) => queryClient.setQueryData(aiSettingsKey(companyId), settings),
  })
}
