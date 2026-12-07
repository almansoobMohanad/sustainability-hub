import { createDiskStorage, type DiskStorage } from './disk'
import { createSupabaseStorage } from './supabase'
import type { FileStorage } from './types'

/*
  Which file storage this server uses (FILE_STORAGE in env.ts):
  - supabase: a private Supabase Storage bucket (needs SUPABASE_URL + SUPABASE_SECRET_KEY)
  - disk:     a folder (FILES_DIR; development default apps/api/.files)
  - off:      no uploads; the COSIRI page says so
  Unset: supabase when SUPABASE_URL is set, else disk in development, else off.
*/

type StorageEnv = {
  NODE_ENV: string
  FILE_STORAGE?: 'disk' | 'supabase' | 'off'
  FILES_DIR?: string
  SUPABASE_URL?: string
  SUPABASE_SECRET_KEY?: string
  FILES_BUCKET: string
  BETTER_AUTH_SECRET: string
}

/** @throws with a clear message when a setting is wrong */
export function createFileStorage(env: StorageEnv, { serverless = false }: { serverless?: boolean } = {}): FileStorage | null {
  const production = env.NODE_ENV === 'production'
  const kind = env.FILE_STORAGE ?? (env.SUPABASE_URL ? 'supabase' : production ? 'off' : 'disk')

  if (kind === 'off') return null
  if (kind === 'supabase') {
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
      throw new Error('FILE_STORAGE=supabase needs SUPABASE_URL and SUPABASE_SECRET_KEY')
    }
    return createSupabaseStorage({ url: env.SUPABASE_URL, secretKey: env.SUPABASE_SECRET_KEY, bucket: env.FILES_BUCKET })
  }
  if (serverless) throw new Error("FILE_STORAGE=disk doesn't work here: serverless instances have no lasting folder. Use supabase")
  if (production && !env.FILES_DIR) throw new Error('FILE_STORAGE=disk needs FILES_DIR (a folder that survives restarts)')
  return createDiskStorage({ dir: env.FILES_DIR ?? '.files', secret: env.BETTER_AUTH_SECRET })
}

export function isDiskStorage(storage: FileStorage | null): storage is DiskStorage {
  return storage?.kind === 'disk'
}

/** For the startup log: never a key */
export function describeFiles(storage: FileStorage | null, env: Pick<StorageEnv, 'FILES_DIR' | 'FILES_BUCKET' | 'SUPABASE_URL'>) {
  if (!storage) return 'File uploads: off (FILE_STORAGE).'
  if (storage.kind === 'disk') return `File uploads: folder ${env.FILES_DIR ?? '.files'}.`
  return `File uploads: Supabase Storage, bucket ${env.FILES_BUCKET} at ${new URL(env.SUPABASE_URL ?? '').host}.`
}
