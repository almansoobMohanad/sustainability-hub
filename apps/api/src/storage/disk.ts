import { createHmac, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, stat, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import type { ApiError } from '../app'
import {
  DOWNLOAD_SECONDS,
  StorageError,
  UPLOAD_SECONDS,
  contentDisposition,
  isStorageKey,
  type FileStorage,
} from './types'

/*
  Files in a folder on this server (FILES_DIR). Works like the Supabase driver,
  so the app needs no second way of uploading: the API hands out short-lived
  addresses under /api/files/<token>, and serves them itself (diskFileRoutes).

  A token is the request's details (what may be done to which key, until when,
  how big, which type and name) plus an HMAC of them with a secret derived from
  BETTER_AUTH_SECRET, so nobody can make or change one. An upload can't replace
  a file that's already there (like Supabase's signed uploads).
*/

type TokenData = {
  /** put = upload, get = download */
  m: 'put' | 'get'
  k: string
  /** Expires (Unix seconds) */
  e: number
  t: string
  /** put: the exact size announced */
  s?: number
  /** get: the name to download it as, and whether to show it inline */
  n?: string
  i?: boolean
}

export type DiskStorage = FileStorage & { kind: 'disk'; routes: Hono }

export function createDiskStorage({
  dir,
  secret,
  now = () => Date.now(),
}: {
  dir: string
  /** BETTER_AUTH_SECRET (a separate key is derived from it) */
  secret: string
  /** For tests */
  now?: () => number
}): DiskStorage {
  const root = resolve(dir)
  const tokenKey = createHmac('sha256', secret).update('hub file storage tokens v1').digest()
  const pathOf = (key: string) => {
    if (!isStorageKey(key)) throw new StorageError('Invalid storage key')
    return join(root, ...key.split('/'))
  }
  const seconds = () => Math.floor(now() / 1000)

  function sign(data: TokenData) {
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url')
    return `${payload}.${createHmac('sha256', tokenKey).update(payload).digest('base64url')}`
  }

  function verify(token: string, method: TokenData['m']): TokenData | null {
    const [payload, signature, extra] = token.split('.')
    if (!payload || !signature || extra !== undefined) return null
    const expected = createHmac('sha256', tokenKey).update(payload).digest()
    const given = Buffer.from(signature, 'base64url')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    let data: TokenData
    try {
      data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as TokenData
    } catch {
      return null
    }
    if (data.m !== method || typeof data.e !== 'number' || data.e < seconds() || !isStorageKey(data.k)) return null
    return data
  }

  const routes = new Hono()
  const refused = (code: string, message: string) => ({ error: { code, message } }) satisfies ApiError

  routes.put('/files/:token', async (c) => {
    const data = verify(c.req.param('token'), 'put')
    if (!data || typeof data.s !== 'number') return c.json(refused('invalid_link', 'This upload address is invalid or has expired.'), 403)
    const body = c.req.raw.body
    if (!body) return c.json(refused('empty', 'No file was sent.'), 400)

    const path = pathOf(data.k)
    await mkdir(dirname(path), { recursive: true })
    let file
    try {
      // wx: never replace a file that's already there
      file = await open(path, 'wx')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return c.json(refused('exists', 'This file was already uploaded.'), 409)
      throw error
    }
    let written = 0
    let finished = false
    try {
      const reader = body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        written += value.byteLength
        if (written > data.s) {
          await reader.cancel().catch(() => {})
          return c.json(refused('too_large', 'The file is bigger than announced.'), 413)
        }
        await file.write(value)
      }
      finished = true
    } finally {
      await file.close()
      // Half a file must not stay behind (it would block a new try)
      if (!finished) await unlink(path).catch(() => {})
    }
    return c.json({ ok: true })
  })

  routes.get('/files/:token', async (c) => {
    const data = verify(c.req.param('token'), 'get')
    if (!data) return c.json(refused('invalid_link', 'This download address is invalid or has expired.'), 403)
    const path = pathOf(data.k)
    let size: number
    try {
      size = (await stat(path)).size
    } catch {
      return c.json(refused('not_found', 'This file no longer exists.'), 404)
    }
    const headers: Record<string, string> = {
      'Content-Type': data.t,
      'Content-Length': String(size),
      'Content-Disposition': contentDisposition(data.n ?? 'document', Boolean(data.i)),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    }
    // Images: nothing may run or load. (PDFs get no policy: browsers' PDF viewers refuse to work under one.)
    if (data.t.startsWith('image/')) headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers })
  })

  return {
    kind: 'disk',
    uploadOrigin: null,
    routes,

    async createUpload(key, { contentType, size }) {
      pathOf(key)
      const token = sign({ m: 'put', k: key, e: seconds() + UPLOAD_SECONDS, t: contentType, s: size })
      return { url: `/api/files/${token}`, headers: { 'Content-Type': contentType } }
    },

    async inspect(key, headBytes) {
      let file
      try {
        file = await open(pathOf(key), 'r')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      try {
        const { size } = await file.stat()
        const head = Buffer.alloc(Math.min(headBytes, size))
        await file.read(head, 0, head.length, 0)
        return { size, head: new Uint8Array(head) }
      } finally {
        await file.close()
      }
    },

    async downloadUrl(key, { fileName, contentType, inline }) {
      pathOf(key)
      const token = sign({ m: 'get', k: key, e: seconds() + DOWNLOAD_SECONDS, t: contentType, n: fileName, i: inline })
      return `/api/files/${token}`
    },

    async delete(keys) {
      for (const key of keys) {
        await unlink(pathOf(key)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    },
  }
}
