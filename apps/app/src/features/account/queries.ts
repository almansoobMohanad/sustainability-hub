import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'

/*
  The signed-in person's own account (/api/v1/account): how they sign in and
  the devices they're signed in on. Not company data, so the key doesn't start
  with ['company', ...]; signing out clears it with everything else.
*/

export type AccountSession = {
  id: string
  current: boolean
  browser: string | null
  os: string | null
  mobile: boolean
  signedInAt: string
}

export type Account = {
  signIn: { password: boolean; google: boolean }
  sessions: AccountSession[]
}

export const accountQueryOptions = queryOptions({
  queryKey: ['account'],
  queryFn: ({ signal }) => api<Account>('/account', { signal }),
})

export function useSignOutDevice() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api<void>(`/account/sessions/${id}`, { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountQueryOptions.queryKey }),
  })
}

export function useSignOutOtherDevices() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ signedOut: number }>('/account/sessions/sign-out-others', { method: 'POST' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountQueryOptions.queryKey }),
  })
}
