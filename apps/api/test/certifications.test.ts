import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { sql } from '@hub/db'
import { FILE_LIMITS } from '@hub/shared/certifications'
import { StorageError, type FileStorage } from '../src/storage/types'
import { APP_URL, addMember, createCompany, createTestApi, type Person, type TestApi, type TestCompany } from './support/test-api'

/*
  COSIRI certifications and their documents: who may do what, other
  companies, the details' rules, uploading (straight to file storage, then
  checked: size and real type from the first bytes), the limits, archiving and
  deleting (files too), the history, and deleting a whole company.

  Files go to the real disk driver in a temporary folder (test-api.ts), so the
  upload and download addresses are exercised for real. The disk driver's
  tokens and the Supabase driver: storage.test.ts.
*/

const api = createTestApi()

let company: TestCompany
let admin: Person
let manager: Person
let member: Person

beforeAll(async () => {
  company = await createCompany(api, { template: false })
  admin = company.admin
  manager = await addMember(api, company, 'manager', 'Mia Manager')
  member = await addMember(api, company, 'member', 'Max Member')
})

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

const details = (change: Record<string, unknown> = {}) => ({
  version: 'cosiri_24',
  level: 3,
  score: 3.25,
  reference: 'COS-2025-0012',
  site: 'Shah Alam plant',
  assessorName: null,
  assessorId: null,
  assessorOrganisation: null,
  assessedOn: '2025-11-20',
  issuedOn: '2025-12-01',
  validUntil: '2027-12-01',
  notes: null,
  ...change,
})

async function addCertification(person: Person, change: Record<string, unknown> = {}) {
  const response = await person.post('/v1/certifications', details(change))
  expect(response.status, JSON.stringify(response.body)).toBe(201)
  return response.body as { id: string; revision: number; files: unknown[] }
}

/** PUTs bytes to an upload address, like the browser does */
async function sendTo(testApi: TestApi, upload: { url: string; headers: Record<string, string> }, content: Uint8Array) {
  const response = await testApi.app.request(new URL(upload.url, APP_URL).href, { method: 'PUT', headers: upload.headers, body: content })
  return { status: response.status, body: (await response.json()) as any }
}

async function startUpload(person: Person, certificationId: string, file: { name?: string; size: number; type?: string | null; kind?: string }) {
  return person.post(`/v1/certifications/${certificationId}/files`, {
    kind: file.kind ?? 'certificate',
    fileName: file.name ?? 'certificate.pdf',
    size: file.size,
    contentType: file.type === undefined ? 'application/pdf' : file.type,
  })
}

/** Start, send, finish: the whole upload */
async function upload(
  person: Person,
  certificationId: string,
  { content = PDF, name, type, kind, testApi = api }: { content?: Uint8Array; name?: string; type?: string | null; kind?: string; testApi?: TestApi } = {},
) {
  const start = await startUpload(person, certificationId, { name, size: content.length, type, kind })
  expect(start.status, JSON.stringify(start.body)).toBe(201)
  const sent = await sendTo(testApi, start.body.upload, content)
  expect(sent.status, JSON.stringify(sent.body)).toBe(200)
  const finish = await person.post(`/v1/certifications/${certificationId}/files/${start.body.file.id}/finish`)
  return { fileId: start.body.file.id as string, finish }
}

const storedPath = (testApi: TestApi, companyId: string, fileId: string) => join(testApi.folder!, 'companies', companyId, fileId)

/** Follows a download redirect and reads the file */
async function download(person: Person, path: string) {
  const redirect = await person.get(path)
  expect(redirect.status, JSON.stringify(redirect.body)).toBe(302)
  const response = await api.app.request(new URL(redirect.headers.get('location')!, APP_URL).href)
  return { response, bytes: Buffer.from(await response.arrayBuffer()) }
}

describe('who can do what', () => {
  test('everyone in the company sees and downloads; Members change nothing', async () => {
    const certification = await addCertification(manager)
    const { fileId, finish } = await upload(manager, certification.id)
    expect(finish.status).toBe(200)

    const list = await member.get('/v1/certifications')
    expect(list.status).toBe(200)
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(certification.id)
    expect((await member.get(`/v1/certifications/${certification.id}`)).status).toBe(200)
    expect((await member.get('/v1/certifications/history')).status).toBe(200)
    const { bytes } = await download(member, `/v1/certifications/${certification.id}/files/${fileId}/download`)
    expect(bytes.equals(PDF)).toBe(true)

    expect((await member.post('/v1/certifications', details())).status).toBe(403)
    expect((await member.patch(`/v1/certifications/${certification.id}`, { ...details({ level: 4 }), revision: 1 })).status).toBe(403)
    expect((await member.post(`/v1/certifications/${certification.id}/archive`)).status).toBe(403)
    expect((await startUpload(member, certification.id, { size: 10 })).status).toBe(403)
    expect((await member.delete(`/v1/certifications/${certification.id}/files/${fileId}`)).status).toBe(403)
  })

  test('Managers add, change, archive and restore, but only Admins delete for good', async () => {
    const certification = await addCertification(manager)
    const { fileId } = await upload(manager, certification.id)
    expect((await manager.delete(`/v1/certifications/${certification.id}/files/${fileId}`)).status).toBe(403)
    expect((await manager.post(`/v1/certifications/${certification.id}/archive`)).status).toBe(200)
    expect((await manager.delete(`/v1/certifications/${certification.id}`)).status).toBe(403)
    expect((await manager.post(`/v1/certifications/${certification.id}/restore`)).status).toBe(200)

    expect((await admin.delete(`/v1/certifications/${certification.id}/files/${fileId}`)).status).toBe(200)
    expect(existsSync(storedPath(api, company.id, fileId))).toBe(false)
  })

  test('nobody signed in gets 401', async () => {
    const response = await api.app.request(`${APP_URL}/api/v1/certifications`)
    expect(response.status).toBe(401)
  })
})

describe('other companies', () => {
  test("see none of this company's certifications or files, not even by id", async () => {
    const certification = await addCertification(admin)
    const { fileId } = await upload(admin, certification.id)
    const other = await createCompany(api, { template: false })
    const outsider = other.admin
    const base = `/v1/certifications/${certification.id}`

    expect((await outsider.get('/v1/certifications')).body.items).toEqual([])
    expect((await outsider.get(base)).status).toBe(404)
    expect((await outsider.patch(base, { ...details(), revision: 1 })).status).toBe(404)
    expect((await outsider.post(`${base}/archive`)).status).toBe(404)
    expect((await outsider.get(`${base}/files/${fileId}/download`)).status).toBe(404)
    expect((await startUpload(outsider, certification.id, { size: 10 })).status).toBe(404)
    expect((await outsider.post(`${base}/files/${fileId}/finish`)).status).toBe(404)
    expect((await outsider.delete(`${base}/files/${fileId}`)).status).toBe(404)
    expect((await outsider.get('/v1/certifications/history')).body.items).toEqual([])
    // Its storage use is its own
    expect((await outsider.get('/v1/certifications')).body.storage.used).toBe(0)
  })
})

describe('details', () => {
  test('saved as sent; empty texts become nothing', async () => {
    const created = await addCertification(admin, { assessorName: '  ', notes: ' Renewal due ', site: '' })
    expect(created).toMatchObject({
      programme: 'cosiri',
      version: 'cosiri_24',
      level: 3,
      score: 3.25,
      assessorName: null,
      site: null,
      notes: 'Renewal due',
      revision: 1,
      archivedAt: null,
      files: [],
      createdBy: { id: admin.id, name: admin.name },
    })
  })

  test.each([
    [{ version: 'cosiri_5' }],
    [{ level: 6 }],
    [{ score: 5.5 }],
    [{ assessedOn: '2999-01-01' }],
    [{ assessedOn: 'last week' }],
    [{ issuedOn: '2025-11-01' }], // before the assessment
    [{ validUntil: '2025-11-30' }], // before it was issued
    [{ reference: 'x'.repeat(201) }],
  ])('%o is refused', async (change) => {
    const response = await admin.post('/v1/certifications', details(change))
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('invalid_request')
  })

  test('a change based on an older revision is refused; an unchanged save changes nothing', async () => {
    const created = await addCertification(admin)
    const path = `/v1/certifications/${created.id}`
    const first = await manager.patch(path, { ...details({ level: 4 }), revision: 1 })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ level: 4, revision: 2, updatedBy: { id: manager.id } })

    const stale = await admin.patch(path, { ...details({ level: 5 }), revision: 1 })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('certification_changed')

    const same = await admin.patch(path, { ...details({ level: 4 }), revision: 2 })
    expect(same.body.revision).toBe(2)
  })

  test("an archived one can't be changed or get files until it's restored", async () => {
    const created = await addCertification(admin)
    const path = `/v1/certifications/${created.id}`
    const archived = await admin.post(`${path}/archive`)
    expect(archived.body.archivedAt).not.toBeNull()
    expect((await admin.patch(path, { ...details({ level: 1 }), revision: archived.body.revision })).status).toBe(409)
    expect((await startUpload(admin, created.id, { size: 10 })).status).toBe(409)
    // Archiving twice is harmless
    expect((await admin.post(`${path}/archive`)).body.revision).toBe(archived.body.revision)

    const list = await admin.get('/v1/certifications?archived=true')
    expect(list.body.items.map((item: { id: string }) => item.id)).toContain(created.id)
    expect((await admin.get('/v1/certifications')).body.items.map((item: { id: string }) => item.id)).not.toContain(created.id)
  })
})

describe('uploads', () => {
  test('a PDF: sent straight to storage, checked, then listed and downloadable under its name', async () => {
    const certification = await addCertification(admin)
    const { fileId, finish } = await upload(admin, certification.id, { name: 'COSIRI certificate 2025.pdf' })
    expect(finish.status).toBe(200)
    expect(finish.body).toMatchObject({ kind: 'certificate', fileName: 'COSIRI certificate 2025.pdf', contentType: 'application/pdf', size: PDF.length })

    const read = await admin.get(`/v1/certifications/${certification.id}`)
    expect(read.body.files).toHaveLength(1)

    const attachment = await download(admin, `/v1/certifications/${certification.id}/files/${fileId}/download`)
    expect(attachment.bytes.equals(PDF)).toBe(true)
    expect(attachment.response.headers.get('content-type')).toBe('application/pdf')
    expect(attachment.response.headers.get('content-disposition')).toMatch(/^attachment; filename="COSIRI certificate 2025.pdf"/)
    expect(attachment.response.headers.get('x-content-type-options')).toBe('nosniff')

    const inline = await download(admin, `/v1/certifications/${certification.id}/files/${fileId}/download?inline=true`)
    expect(inline.response.headers.get('content-disposition')).toMatch(/^inline;/)
  })

  test("a file isn't shown until it's checked, and one that never arrived can be tried again", async () => {
    const certification = await addCertification(admin)
    const start = await startUpload(admin, certification.id, { size: PDF.length })
    expect((await admin.get(`/v1/certifications/${certification.id}`)).body.files).toEqual([])
    expect((await admin.get(`/v1/certifications/${certification.id}/files/${start.body.file.id}/download`)).status).toBe(404)

    const early = await admin.post(`/v1/certifications/${certification.id}/files/${start.body.file.id}/finish`)
    expect(early.status).toBe(409)
    expect(early.body.error.code).toBe('not_uploaded')

    expect((await sendTo(api, start.body.upload, PDF)).status).toBe(200)
    expect((await admin.post(`/v1/certifications/${certification.id}/files/${start.body.file.id}/finish`)).status).toBe(200)
  })

  test('the real type decides, never the name: an HTML page called .pdf is removed', async () => {
    const certification = await addCertification(admin)
    const html = Buffer.from('<html><script>alert(1)</script></html>')
    const { fileId, finish } = await upload(admin, certification.id, { content: html, name: 'certificate.pdf' })
    expect(finish.status).toBe(400)
    expect(finish.body.error.code).toBe('file_invalid')
    expect(existsSync(storedPath(api, company.id, fileId))).toBe(false)
    expect((await admin.get(`/v1/certifications/${certification.id}`)).body.files).toEqual([])
  })

  test('a PDF named .png is refused with what it really is', async () => {
    const certification = await addCertification(admin)
    const { finish } = await upload(admin, certification.id, { content: PDF, name: 'scan.png', type: 'image/png' })
    expect(finish.status).toBe(400)
    expect(finish.body.error.message).toMatch(/really a PDF/)
    // A real PNG is fine; with no type from the browser, the name decides what it should be
    const png = await upload(admin, certification.id, { content: PNG, name: 'scan.png', type: null })
    expect(png.finish.status).toBe(200)
    expect(png.finish.body.contentType).toBe('image/png')
  })

  test('only the announced size: more is cut off, a different file is refused', async () => {
    const certification = await addCertification(admin)
    const start = await startUpload(admin, certification.id, { size: 10 })
    const tooBig = await sendTo(api, start.body.upload, PDF)
    expect(tooBig.status).toBe(413)
    expect(existsSync(storedPath(api, company.id, start.body.file.id))).toBe(false)

    const shorter = await sendTo(api, start.body.upload, PDF.subarray(0, 8))
    expect(shorter.status).toBe(200)
    const finish = await admin.post(`/v1/certifications/${certification.id}/files/${start.body.file.id}/finish`)
    expect(finish.status).toBe(400)
  })

  test("an upload address can't replace a file", async () => {
    const certification = await addCertification(admin)
    const start = await startUpload(admin, certification.id, { size: PDF.length })
    expect((await sendTo(api, start.body.upload, PDF)).status).toBe(200)
    const again = await sendTo(api, start.body.upload, Buffer.from('%PDF-evil-but-same-size-and-then-some'.slice(0, PDF.length)))
    expect(again.status).toBe(409)
  })

  test.each([
    [{ size: 0 }, /empty/],
    [{ size: FILE_LIMITS.maxBytes + 1 }, /the most is 20 MB/],
    [{ size: 100, name: 'report.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, /Only PDF/],
    [{ size: 100, name: 'page.html', type: 'text/html' }, /Only PDF/],
  ])('%o is refused before anything is sent', async (file, message) => {
    const certification = await addCertification(admin)
    const response = await startUpload(admin, certification.id, file)
    expect(response.status).toBe(400)
    expect(response.body.error.message).toMatch(message)
  })
})

describe('limits', () => {
  test("files per certification; unfinished uploads count towards the company's 200 MB", async () => {
    const own = await createCompany(api, { template: false })
    const first = await addCertification(own.admin)
    // 10 announced files of 20 MB, none sent: the company is full
    for (let index = 0; index < FILE_LIMITS.filesPerCertification; index++) {
      expect((await startUpload(own.admin, first.id, { size: FILE_LIMITS.maxBytes })).status).toBe(201)
    }
    const eleventh = await startUpload(own.admin, first.id, { size: 1 })
    expect(eleventh.status).toBe(409)

    const second = await addCertification(own.admin)
    const full = await startUpload(own.admin, second.id, { size: 1000 })
    expect(full.status).toBe(409)
    expect(full.body.error.code).toBe('storage_full')
    expect((await own.admin.get('/v1/certifications')).body.storage).toEqual({ used: FILE_LIMITS.companyBytes, limit: FILE_LIMITS.companyBytes })

    // An unfinished upload can be cancelled by whoever may upload, which frees its space
    expect((await own.admin.get(`/v1/certifications/${first.id}`)).body.files).toEqual([])
    const [pending] = (
      await api.db.execute<{ id: string }>(sql`select id from certification_files where certification_id = ${first.id} limit 1`)
    ).rows
    expect((await own.admin.delete(`/v1/certifications/${first.id}/files/${pending!.id}`)).status).toBe(200)
    expect((await startUpload(own.admin, second.id, { size: 1000 })).status).toBe(201)
  })

  test('uploads never finished are cleaned up when the company starts another', async () => {
    const own = await createCompany(api, { template: false })
    const certification = await addCertification(own.admin)
    const start = await startUpload(own.admin, certification.id, { size: PDF.length })
    expect((await sendTo(api, start.body.upload, PDF)).status).toBe(200)
    const fileId = start.body.file.id
    await api.db.execute(sql`update certification_files set created_at = now() - interval '3 hours' where id = ${fileId}`)

    expect((await startUpload(own.admin, certification.id, { size: 10 })).status).toBe(201)
    expect(existsSync(storedPath(api, own.id, fileId))).toBe(false)
    const { rows } = await api.db.execute(sql`select 1 from certification_files where id = ${fileId}`)
    expect(rows).toHaveLength(0)
  })
})

describe('archive and delete', () => {
  test("only archived ones can be deleted; their files go too, and the history still names them", async () => {
    const certification = await addCertification(manager, { reference: 'COS-DELETE-ME' })
    const { fileId } = await upload(manager, certification.id)
    const path = `/v1/certifications/${certification.id}`

    const notArchived = await admin.delete(path)
    expect(notArchived.status).toBe(409)
    expect(notArchived.body.error.code).toBe('not_archived')

    expect((await manager.post(`${path}/archive`)).status).toBe(200)
    expect((await admin.delete(path)).status).toBe(200)
    expect(existsSync(storedPath(api, company.id, fileId))).toBe(false)
    expect((await admin.get(path)).status).toBe(404)

    const history = (await member.get('/v1/certifications/history')).body.items
    const deleted = history.find((item: { action: string; details: { reference?: string } }) => item.action === 'deleted' && item.details.reference === 'COS-DELETE-ME')
    expect(deleted).toMatchObject({ actor: { id: admin.id }, certificationId: null, details: { version: 'cosiri_24', files: 1 } })
    const actions = history
      .filter((item: { details: { reference?: string } }) => item.details.reference === 'COS-DELETE-ME')
      .map((item: { action: string }) => item.action)
    expect(actions).toEqual(['deleted', 'archived', 'file_added', 'created'])
  })

  test('history comes in pages of 20, newest first', async () => {
    const own = await createCompany(api, { template: false })
    for (let index = 0; index < 11; index++) {
      const created = await addCertification(own.admin)
      await own.admin.post(`/v1/certifications/${created.id}/archive`)
    }
    const first = await own.admin.get('/v1/certifications/history')
    expect(first.body.items).toHaveLength(20)
    expect(first.body.items[0].action).toBe('archived')
    const second = await own.admin.get(`/v1/certifications/history?cursor=${first.body.nextCursor}`)
    expect(second.body.items).toHaveLength(2)
    expect(second.body.nextCursor).toBeNull()
    expect((await own.admin.get('/v1/certifications/history?cursor=nonsense')).status).toBe(400)
  })

  test('the list comes in pages of 20, newest assessment first', async () => {
    const own = await createCompany(api, { template: false })
    for (let day = 1; day <= 21; day++) await addCertification(own.admin, { assessedOn: `2025-01-${String(day).padStart(2, '0')}`, issuedOn: null })
    const first = await own.admin.get('/v1/certifications')
    expect(first.body.items).toHaveLength(20)
    expect(first.body.items[0].assessedOn).toBe('2025-01-21')
    expect(first.body.counts).toEqual({ current: 21, archived: 0 })
    const second = await own.admin.get(`/v1/certifications?cursor=${first.body.nextCursor}`)
    expect(second.body.items.map((item: { assessedOn: string }) => item.assessedOn)).toEqual(['2025-01-01'])
  })
})

describe('deleting a company', () => {
  test('deletes its files from storage too', async () => {
    const own = await createCompany(api, { template: false })
    const certification = await addCertification(own.admin)
    const { fileId } = await upload(own.admin, certification.id)
    expect(existsSync(storedPath(api, own.id, fileId))).toBe(true)

    const deleted = await own.admin.post('/auth/organization/delete', { organizationId: own.id })
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200)
    expect(existsSync(storedPath(api, own.id, fileId))).toBe(false)
  })
})

describe('when storage fails or is off', () => {
  test('a failed delete changes nothing (503), and the company stays when its files can\'t be deleted', async () => {
    const failing = createTestApi()
    const storage: FileStorage = failing.files!
    const original = storage.delete.bind(storage)
    let broken = false
    storage.delete = (keys) => (broken ? Promise.reject(new StorageError('down')) : original(keys))

    const own = await createCompany(failing, { template: false })
    const certification = await addCertification(own.admin)
    const { fileId } = await upload(own.admin, certification.id, { testApi: failing })
    const path = `/v1/certifications/${certification.id}`
    await own.admin.post(`${path}/archive`)

    broken = true
    const response = await own.admin.delete(path)
    expect(response.status).toBe(503)
    expect(response.body.error.code).toBe('storage_unavailable')
    expect((await own.admin.get(path)).status).toBe(200)
    expect((await own.admin.delete(`${path}/files/${fileId}`)).status).toBe(503)

    const companyDelete = await own.admin.post('/auth/organization/delete', { organizationId: own.id })
    expect(companyDelete.status).toBe(503)
    expect((await own.admin.get(path)).status).toBe(200)
    broken = false
    expect((await own.admin.delete(path)).status).toBe(200)
  })

  test('uploads off: the list says so, an upload is refused', async () => {
    const off = createTestApi({ files: null })
    const own = await createCompany(off, { template: false })
    const certification = await addCertification(own.admin)
    expect((await own.admin.get('/v1/certifications')).body.uploads).toBe(false)
    const start = await startUpload(own.admin, certification.id, { size: 10 })
    expect(start.status).toBe(503)
    expect(start.body.error.code).toBe('uploads_off')
  })
})
