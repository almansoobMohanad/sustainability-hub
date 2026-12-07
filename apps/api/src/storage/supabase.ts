import { DOWNLOAD_SECONDS, StorageError, isStorageKey, type FileStorage } from './types'

/*
  A PRIVATE Supabase Storage bucket, through its REST API
  (https://supabase.com/docs/reference/api, storage section), with the
  project's secret key, which never leaves this server:
  - upload: POST /object/upload/sign/<bucket>/<key> gives a signed upload URL
    (valid 2 hours, fixed by Supabase; it can't replace an existing file); the
    browser PUTs the file there itself, so big files never go through the API
    (Vercel's request limit is 4.5 MB).
  - check: GET /object/authenticated/<bucket>/<key> with a Range header: the
    first bytes and, from Content-Range, the size.
  - download: POST /object/sign/<bucket>/<key> gives a signed URL valid for
    DOWNLOAD_SECONDS; `download=<name>` makes it a download under that name.
  - delete: DELETE /object/<bucket> with the keys.

  The bucket's own limits (file size, allowed types; set up in docs/deploying.md)
  are a second line of defence; the API checks every file itself anyway.
  Error texts from Supabase are never kept or logged: only the status.
*/

const TIMEOUT_MS = 15_000

export function createSupabaseStorage({
  url,
  secretKey,
  bucket,
}: {
  /** https://<project>.supabase.co */
  url: string
  /** The project's secret key (sb_secret_...) or legacy service_role key */
  secretKey: string
  bucket: string
}): FileStorage {
  const base = `${url.replace(/\/+$/, '')}/storage/v1`
  const auth = { apikey: secretKey, Authorization: `Bearer ${secretKey}` }
  const objectPath = (key: string) => {
    if (!isStorageKey(key)) throw new StorageError('Invalid storage key')
    return `${encodeURIComponent(bucket)}/${key}`
  }

  async function call(path: string, init: { method: string; headers?: Record<string, string>; body?: unknown }) {
    try {
      return await fetch(`${base}${path}`, {
        method: init.method,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { ...auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      })
    } catch {
      throw new StorageError(`File storage didn't answer (${init.method})`)
    }
  }

  async function json(response: Response, what: string): Promise<Record<string, unknown>> {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new StorageError(`File storage refused to ${what} (HTTP ${response.status})`)
    }
    const value: unknown = await response.json().catch(() => null)
    if (!value || typeof value !== 'object') throw new StorageError(`File storage answered ${what} without JSON`)
    return value as Record<string, unknown>
  }

  /** A path Supabase returned ("/object/...?token=...") as a full address on the same project */
  function signedAddress(value: unknown, prefix: string) {
    if (typeof value !== 'string' || !value.startsWith(prefix) || !value.includes('token=')) {
      throw new StorageError('File storage answered with an unexpected address')
    }
    return `${base}${value}`
  }

  return {
    kind: 'supabase',
    uploadOrigin: new URL(url).origin,

    async createUpload(key, { contentType }) {
      const response = await call(`/object/upload/sign/${objectPath(key)}`, { method: 'POST', body: {} })
      const data = await json(response, 'give an upload address')
      return {
        url: signedAddress(data.url, '/object/upload/sign/'),
        // x-upsert false: the address can't replace a file that's already there
        headers: { 'Content-Type': contentType, 'x-upsert': 'false' },
      }
    },

    async inspect(key, headBytes) {
      const response = await call(`/object/authenticated/${objectPath(key)}`, {
        method: 'GET',
        headers: { Range: `bytes=0-${Math.max(0, headBytes - 1)}` },
      })
      if (response.status === 404 || response.status === 400) {
        // Supabase answers a missing file with 400 + "not_found" in some versions; read a little to tell
        const text = (await response.text().catch(() => '')).slice(0, 2_000)
        if (response.status === 404 || /not.?found/i.test(text)) return null
        throw new StorageError(`File storage refused to read a file (HTTP ${response.status})`)
      }
      if (response.status !== 200 && response.status !== 206) {
        await response.body?.cancel().catch(() => {})
        throw new StorageError(`File storage refused to read a file (HTTP ${response.status})`)
      }
      const range = response.headers.get('content-range')?.match(/\/(\d+)$/)
      const size = Number(range?.[1] ?? response.headers.get('content-length'))
      const head = await readFirst(response, headBytes)
      if (!Number.isSafeInteger(size)) throw new StorageError("File storage didn't say how big the file is")
      return { size, head }
    },

    async downloadUrl(key, { fileName, inline }) {
      const response = await call(`/object/sign/${objectPath(key)}`, { method: 'POST', body: { expiresIn: DOWNLOAD_SECONDS } })
      const data = await json(response, 'give a download address')
      const address = signedAddress(data.signedURL ?? data.signedUrl, '/object/sign/')
      return inline ? address : `${address}&download=${encodeURIComponent(fileName)}`
    },

    async delete(keys) {
      for (let start = 0; start < keys.length; start += 1000) {
        const batch = keys.slice(start, start + 1000)
        batch.forEach(objectPath)
        const response = await call(`/object/${encodeURIComponent(bucket)}`, { method: 'DELETE', body: { prefixes: batch } })
        await json(response, 'delete files')
      }
    },
  }
}

/** The first `count` bytes of a response; the rest isn't downloaded */
async function readFirst(response: Response, count: number) {
  const head = new Uint8Array(count)
  let filled = 0
  const reader = response.body?.getReader()
  if (!reader) return head.slice(0, 0)
  while (filled < count) {
    const { done, value } = await reader.read()
    if (done) break
    const take = Math.min(value.byteLength, count - filled)
    head.set(value.subarray(0, take), filled)
    filled += take
  }
  await reader.cancel().catch(() => {})
  return head.slice(0, filled)
}

