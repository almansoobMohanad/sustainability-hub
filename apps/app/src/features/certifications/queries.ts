import { infiniteQueryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { fileTypeFromName, isFileType, type CosiriInput, type FileKind } from '@hub/shared/certifications'
import { ApiRequestError, api } from '@/lib/api'

/*
  The company's COSIRI assessments and their documents (/api/v1/certifications).
  Keys start with ['company', id, 'certifications'], so every change refreshes
  the lists, the counts and the history together.
*/

type Person = { id: string; name: string } | null

export type CertificationFile = {
  id: string
  kind: FileKind
  fileName: string
  contentType: string
  size: number
  createdAt: string
  createdBy: Person
}

export type Certification = CosiriInput & {
  id: string
  programme: 'cosiri'
  revision: number
  archivedAt: string | null
  archivedBy: Person
  createdAt: string
  createdBy: Person
  updatedAt: string
  updatedBy: Person
  files: CertificationFile[]
}

export type CertificationPage = {
  items: Certification[]
  nextCursor: string | null
  counts: { current: number; archived: number }
  uploads: boolean
  storage: { used: number; limit: number }
}

export type CertificationEvent = {
  id: string
  action: 'created' | 'updated' | 'archived' | 'restored' | 'deleted' | 'file_added' | 'file_removed'
  actor: Person
  createdAt: string
  certificationId: string | null
  details: { version?: string; assessedOn?: string; reference?: string | null; changed?: string[]; fileName?: string; kind?: FileKind; files?: number }
}

const certificationsKey = (companyId: string) => ['company', companyId, 'certifications'] as const

export const certificationsQueryOptions = (companyId: string, archived: boolean) =>
  infiniteQueryOptions({
    queryKey: [...certificationsKey(companyId), 'list', archived],
    queryFn: ({ pageParam, signal }) =>
      api<CertificationPage>(`/certifications?archived=${archived}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, {
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

export const certificationHistoryQueryOptions = (companyId: string) =>
  infiniteQueryOptions({
    queryKey: [...certificationsKey(companyId), 'history'],
    queryFn: ({ pageParam, signal }) =>
      api<{ items: CertificationEvent[]; nextCursor: string | null }>(
        `/certifications/history${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

/** Refreshes the lists and the history (after uploads, which aren't mutations) */
export function useRefreshCertifications(companyId: string) {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: certificationsKey(companyId) })
}

/** A mutation that refreshes everything about certifications when it's done */
function useCertificationMutation<V, R>(companyId: string, run: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSettled: () => queryClient.invalidateQueries({ queryKey: certificationsKey(companyId) }),
  })
}

export const useCreateCertification = (companyId: string) =>
  useCertificationMutation(companyId, (input: CosiriInput) => api<Certification>('/certifications', { method: 'POST', json: input }))

export const useUpdateCertification = (companyId: string) =>
  useCertificationMutation(companyId, ({ id, revision, input }: { id: string; revision: number; input: CosiriInput }) =>
    api<Certification>(`/certifications/${id}`, { method: 'PATCH', json: { ...input, revision } }),
  )

export const useArchiveCertification = (companyId: string) =>
  useCertificationMutation(companyId, ({ id, archive }: { id: string; archive: boolean }) =>
    api<Certification>(`/certifications/${id}/${archive ? 'archive' : 'restore'}`, { method: 'POST' }),
  )

export const useDeleteCertification = (companyId: string) =>
  useCertificationMutation(companyId, (id: string) => api(`/certifications/${id}`, { method: 'DELETE' }))

export const useDeleteFile = (companyId: string) =>
  useCertificationMutation(companyId, ({ certificationId, fileId }: { certificationId: string; fileId: string }) =>
    api(`/certifications/${certificationId}/files/${fileId}`, { method: 'DELETE' }),
  )

/** Opens (inline) or downloads a file: the API checks the permission and redirects to a short-lived address */
export const fileUrl = (certificationId: string, fileId: string, inline: boolean) =>
  `/api/v1/certifications/${certificationId}/files/${fileId}/download${inline ? '?inline=true' : ''}`

/**
 * Uploads one file: the API gives an address, the browser sends the file
 * there itself (in the cloud: straight to file storage), then the API checks
 * it. If sending fails, the unfinished upload is cancelled, so it doesn't
 * keep taking up the company's space.
 */
export async function uploadFile(
  certificationId: string,
  file: File,
  kind: FileKind,
  onProgress?: (fraction: number) => void,
): Promise<CertificationFile> {
  const contentType = isFileType(file.type) ? file.type : fileTypeFromName(file.name)
  const start = await api<{ file: CertificationFile; upload: { url: string; method: 'PUT'; headers: Record<string, string> } }>(
    `/certifications/${certificationId}/files`,
    { method: 'POST', json: { kind, fileName: file.name, size: file.size, contentType } },
  )
  const base = `/certifications/${certificationId}/files/${start.file.id}`
  try {
    await send(start.upload, file, onProgress)
  } catch (error) {
    await api(base, { method: 'DELETE' }).catch(() => {})
    throw error
  }
  try {
    return await api<CertificationFile>(`${base}/finish`, { method: 'POST' })
  } catch (error) {
    // Refused files are removed by the API; one that didn't arrive is cancelled here
    if (error instanceof ApiRequestError && error.code === 'not_uploaded') await api(base, { method: 'DELETE' }).catch(() => {})
    throw error
  }
}

/** PUT with progress (fetch can't report upload progress) */
function send(upload: { url: string; headers: Record<string, string> }, file: File, onProgress?: (fraction: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', upload.url)
    for (const [name, value] of Object.entries(upload.headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total)
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return resolve()
      let message = `The upload was refused (HTTP ${request.status}).`
      try {
        message = (JSON.parse(request.responseText) as { error?: { message?: string } }).error?.message ?? message
      } catch {
        // not JSON: the general message
      }
      reject(new ApiRequestError(request.status, 'upload_failed', message))
    }
    request.onerror = () => reject(new TypeError('Network error'))
    request.send(file)
  })
}
