import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createDiskStorage } from '../src/storage/disk'
import { createFileStorage } from '../src/storage/config'
import { createSupabaseStorage } from '../src/storage/supabase'
import { StorageError, contentDisposition, storageKey } from '../src/storage/types'

/*
  The two file storage drivers on their own. The API's use of them (uploads,
  checks, permissions): certifications.test.ts.
*/

const COMPANY = '11111111-1111-4111-8111-111111111111'
const FILE = '22222222-2222-4222-8222-222222222222'
const KEY = storageKey(COMPANY, FILE)
const PDF = Buffer.from('%PDF-1.7\nhello\n')

describe('storage keys', () => {
  test('only companies/<uuid>/<uuid>', () => {
    expect(KEY).toBe(`companies/${COMPANY}/${FILE}`)
    expect(() => storageKey('..', FILE)).toThrow()
    expect(() => storageKey(COMPANY, `${FILE}/../x`)).toThrow()
  })

  test('download names: exact in UTF-8, safe ASCII for old browsers', () => {
    expect(contentDisposition('Sijil "COSIRI" ✓.pdf', false)).toBe(
      `attachment; filename="Sijil _COSIRI_ _.pdf"; filename*=UTF-8''Sijil%20%22COSIRI%22%20%E2%9C%93.pdf`,
    )
  })
})

describe('disk driver', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hub-storage-'))
  let now = Date.now()
  const disk = createDiskStorage({ dir: folder, secret: 'a-test-secret-that-is-long-enough-123', now: () => now })
  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  const send = (url: string, body: Uint8Array, method = 'PUT') =>
    disk.routes.request(url.replace(/^\/api/, ''), { method, body: method === 'PUT' ? body : undefined })

  test('upload, check, download, delete', async () => {
    const upload = await disk.createUpload(KEY, { contentType: 'application/pdf', size: PDF.length })
    expect(upload.url).toMatch(/^\/api\/files\//)
    expect((await send(upload.url, PDF)).status).toBe(200)

    const stored = await disk.inspect(KEY, 5)
    expect(stored?.size).toBe(PDF.length)
    expect(Buffer.from(stored!.head).toString()).toBe('%PDF-')

    const url = await disk.downloadUrl(KEY, { fileName: 'a.pdf', contentType: 'application/pdf', inline: false })
    const response = await disk.routes.request(url.replace(/^\/api/, ''))
    expect(Buffer.from(await response.arrayBuffer()).equals(PDF)).toBe(true)

    await disk.delete([KEY])
    await disk.delete([KEY]) // already gone: fine
    expect(await disk.inspect(KEY, 5)).toBeNull()
    expect((await disk.routes.request(url.replace(/^\/api/, ''))).status).toBe(404)
  })

  test('tokens: changed, swapped or expired ones are refused', async () => {
    const upload = await disk.createUpload(KEY, { contentType: 'application/pdf', size: 100 })
    const [payload, signature] = upload.url.slice('/api/files/'.length).split('.')
    const data = JSON.parse(Buffer.from(payload!, 'base64url').toString())

    // Another company's key, or a bigger size, with the old signature
    for (const change of [{ k: `companies/${FILE}/${COMPANY}` }, { s: 10 ** 9 }]) {
      const forged = Buffer.from(JSON.stringify({ ...data, ...change })).toString('base64url')
      expect((await send(`/api/files/${forged}.${signature}`, PDF)).status).toBe(403)
    }
    // A download token can't upload, an upload token can't download
    const download = await disk.downloadUrl(KEY, { fileName: 'a.pdf', contentType: 'application/pdf', inline: true })
    expect((await send(download, PDF)).status).toBe(403)
    expect((await disk.routes.request(upload.url.replace(/^\/api/, ''))).status).toBe(403)
    // Another server's secret
    const other = createDiskStorage({ dir: folder, secret: 'another-secret-that-is-long-enough-456' })
    const foreign = await other.createUpload(KEY, { contentType: 'application/pdf', size: 100 })
    expect((await send(foreign.url, PDF)).status).toBe(403)

    // Two hours later
    now += 2 * 60 * 60 * 1000 + 1000
    expect((await send(upload.url, PDF)).status).toBe(403)
    expect((await disk.routes.request(download.replace(/^\/api/, ''))).status).toBe(403)
  })
})

describe('Supabase driver (against a stand-in server)', () => {
  type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string }
  const seen: Seen[] = []
  let answer: (request: Seen, response: ServerResponse) => void = (_, response) => response.end()
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const entry = { method: request.method!, url: request.url!, headers: request.headers, body }
      seen.push(entry)
      answer(entry, response)
    })
  })
  let base = ''
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })
  const storage = () => createSupabaseStorage({ url: base, secretKey: 'sb_secret_test', bucket: 'company-files' })
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(value))
  }

  test('upload address: signed by Supabase, with the secret key only on our side', async () => {
    seen.length = 0
    answer = (_, response) => json(response, 200, { url: `/object/upload/sign/company-files/${KEY}?token=abc` })
    const upload = await storage().createUpload(KEY, { contentType: 'application/pdf', size: 10 })
    expect(seen[0]).toMatchObject({ method: 'POST', url: `/storage/v1/object/upload/sign/company-files/${KEY}` })
    expect(seen[0]!.headers.authorization).toBe('Bearer sb_secret_test')
    expect(upload.url).toBe(`${base}/storage/v1/object/upload/sign/company-files/${KEY}?token=abc`)
    expect(JSON.stringify(upload.headers)).not.toContain('sb_secret')
    expect(storage().uploadOrigin).toBe(base)
  })

  test('check: the first bytes with a Range request, the size from Content-Range', async () => {
    answer = (request, response) => {
      expect(request.headers.range).toBe('bytes=0-7')
      response.writeHead(206, { 'Content-Range': `bytes 0-7/123456` })
      response.end(PDF.subarray(0, 8))
    }
    const stored = await storage().inspect(KEY, 8)
    expect(stored?.size).toBe(123456)
    expect(Buffer.from(stored!.head).toString()).toBe('%PDF-1.7')
  })

  test('check: a missing file (404, or 400 "not_found" in some versions) is null; other errors throw', async () => {
    answer = (_, response) => json(response, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' })
    expect(await storage().inspect(KEY, 8)).toBeNull()
    answer = (_, response) => json(response, 404, {})
    expect(await storage().inspect(KEY, 8)).toBeNull()
    answer = (_, response) => json(response, 500, { message: 'secret detail sb_secret_test' })
    const error = await storage().inspect(KEY, 8).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StorageError)
    expect((error as Error).message).not.toContain('secret detail')
  })

  test('download address: valid 10 minutes, with the name for downloads', async () => {
    seen.length = 0
    answer = (_, response) => json(response, 200, { signedURL: `/object/sign/company-files/${KEY}?token=xyz` })
    const url = await storage().downloadUrl(KEY, { fileName: 'Sijil COSIRI.pdf', contentType: 'application/pdf', inline: false })
    expect(JSON.parse(seen[0]!.body)).toEqual({ expiresIn: 600 })
    expect(url).toBe(`${base}/storage/v1/object/sign/company-files/${KEY}?token=xyz&download=Sijil%20COSIRI.pdf`)
    const inline = await storage().downloadUrl(KEY, { fileName: 'x.pdf', contentType: 'application/pdf', inline: true })
    expect(inline).not.toContain('download=')
  })

  test('an address elsewhere is never used, and redirects are never followed', async () => {
    answer = (_, response) => json(response, 200, { signedURL: 'https://evil.example/object/sign/x?token=1' })
    await expect(storage().downloadUrl(KEY, { fileName: 'x', contentType: 'application/pdf', inline: true })).rejects.toThrow(StorageError)
    answer = (_, response) => {
      response.writeHead(302, { Location: 'https://evil.example/' })
      response.end()
    }
    await expect(storage().createUpload(KEY, { contentType: 'application/pdf', size: 1 })).rejects.toThrow(StorageError)
  })

  test('delete: all keys in one request', async () => {
    seen.length = 0
    answer = (_, response) => json(response, 200, [])
    await storage().delete([KEY, storageKey(COMPANY, COMPANY)])
    expect(seen[0]).toMatchObject({ method: 'DELETE', url: '/storage/v1/object/company-files' })
    expect(JSON.parse(seen[0]!.body)).toEqual({ prefixes: [KEY, `companies/${COMPANY}/${COMPANY}`] })
  })
})

describe('configuration', () => {
  const env = { NODE_ENV: 'production', FILES_BUCKET: 'company-files', BETTER_AUTH_SECRET: 'x'.repeat(32) }

  test('off in production unless set; Supabase when its address is set; a folder in development', () => {
    expect(createFileStorage(env)).toBeNull()
    expect(createFileStorage({ ...env, SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SECRET_KEY: 'k' })?.kind).toBe('supabase')
    expect(createFileStorage({ ...env, NODE_ENV: 'development' })?.kind).toBe('disk')
  })

  test('refuses settings that would lose files or leak nothing useful', () => {
    expect(() => createFileStorage({ ...env, SUPABASE_URL: 'https://p.supabase.co' })).toThrow(/SUPABASE_SECRET_KEY/)
    expect(() => createFileStorage({ ...env, FILE_STORAGE: 'disk' })).toThrow(/FILES_DIR/)
    expect(() => createFileStorage({ ...env, FILE_STORAGE: 'disk', FILES_DIR: '/data' }, { serverless: true })).toThrow(/serverless/)
  })
})
