/*
  File storage for company documents (COSIRI certificates and reports).

  Files never pass through the database, and in the cloud not even through
  the API: the browser sends a file straight to storage with a short-lived
  upload address, then asks the API to check it (size and real type, from its
  first bytes) before it's shown to anyone. Downloads get a short-lived address
  too, given only after a permission check.

  Two drivers, chosen by FILE_STORAGE (storage/config.ts):
  - disk: a folder on this server (development, Docker, later the desktop
    app); the API itself serves the upload and download addresses (disk.ts).
  - supabase: a PRIVATE Supabase Storage bucket (the cloud); its signed URLs
    (supabase.ts).

  Keys are always companies/<company id>/<file id> (storageKey), made by the
  API, never by the browser.
*/

export type UploadTicket = {
  /** Where the browser PUTs the file (the body = the file's bytes) */
  url: string
  /** Headers the browser must send with it */
  headers: Record<string, string>
}

export type StoredFile = {
  size: number
  /** The first bytes (at most `headBytes`), to tell what the file really is */
  head: Uint8Array
}

export interface FileStorage {
  kind: 'disk' | 'supabase'
  /** The origin the browser uploads to, when it isn't our own (for the page's CSP) */
  uploadOrigin: string | null
  /** An address the browser can upload ONE new file to (it can't replace an existing one) */
  createUpload(key: string, file: { contentType: string; size: number }): Promise<UploadTicket>
  /** Size and first bytes of a stored file; null when there's no file under that key */
  inspect(key: string, headBytes: number): Promise<StoredFile | null>
  /** A short-lived address that shows (inline) or downloads the file under `fileName` */
  downloadUrl(key: string, file: { fileName: string; contentType: string; inline: boolean }): Promise<string>
  /** Deletes these files; keys without a file are fine */
  delete(keys: string[]): Promise<void>
}

/** Storage didn't answer as expected. Never carries the provider's error text (it could repeat a key). */
export class StorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorageError'
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const KEY_PATTERN = new RegExp(`^companies/${UUID}/${UUID}$`)

export function storageKey(companyId: string, fileId: string) {
  const key = `companies/${companyId}/${fileId}`
  if (!isStorageKey(key)) throw new Error('Invalid storage key')
  return key
}

/** Only keys the API makes: no "..", no other folders */
export function isStorageKey(value: string) {
  return KEY_PATTERN.test(value)
}

/** Seconds an upload address stays valid (Supabase's signed upload URLs: 2 hours, fixed) */
export const UPLOAD_SECONDS = 2 * 60 * 60
/** Seconds a download address stays valid (enough to open it, and for a PDF viewer's later range requests) */
export const DOWNLOAD_SECONDS = 10 * 60

/**
 * A Content-Disposition header for a download under `fileName` (RFC 6266):
 * a plain ASCII fallback plus the exact UTF-8 name.
 */
export function contentDisposition(fileName: string, inline: boolean) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}
