import { randomUUID } from 'node:crypto'
import { createRoute, z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { and, desc, eq, inArray, sql, type Database } from '@hub/db'
import { certificationEvents, certificationFiles, certifications, users } from '@hub/db/schema'
import {
  CERTIFICATION_LIMITS,
  FILE_KINDS,
  FILE_LIMITS,
  FILE_SIGNATURE_BYTES,
  FILE_TYPES,
  cleanFileName,
  cosiriProblem,
  fileProblem,
  fileTypeFromName,
  fileTypeOf,
  isFileType,
  type CosiriInput,
} from '@hub/shared/certifications'
import { can } from '@hub/shared/permissions'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import {
  certificationCounts,
  changedFields,
  detailsOf,
  findCertification,
  inputOf,
  latestToday,
  listCertifications,
  lockCompanyFiles,
  readCertification,
  recordEvent,
  snapshot,
  storageUsed,
  withFiles,
} from '../certifications/store'
import { StorageError, UPLOAD_SECONDS, storageKey, type FileStorage } from '../storage/types'
import { createRouter, errorResponse, forbidden } from './common'
import { PersonSchema, invalid } from './report-common'

/*
  The active company's certifications (COSIRI assessments) and their documents.
  Everyone in the company sees and downloads them; Admins and Managers add,
  change, archive and restore them (certifications:update); only Admins delete
  for good, a certification or a checked file (certifications:delete).

    GET    /api/v1/certifications                          current or archived (?archived=true), pages of 20
    POST   /api/v1/certifications                          add an assessment
    GET    /api/v1/certifications/history                  who did what, newest first
    GET    /api/v1/certifications/{id}                     one, with its files
    PATCH  /api/v1/certifications/{id}                     change its details (sends `revision`)
    POST   /api/v1/certifications/{id}/archive | /restore
    DELETE /api/v1/certifications/{id}                     an archived one, with its files (Admin)
    POST   /api/v1/certifications/{id}/files               start an upload: an address to PUT the file to
    POST   /api/v1/certifications/{id}/files/{fileId}/finish   check the uploaded file; then it's shown
    DELETE /api/v1/certifications/{id}/files/{fileId}      remove a file (Admin; an unfinished upload: its uploader's roles too)
    GET    /api/v1/certifications/{id}/files/{fileId}/download   redirect to a short-lived address

  Uploads: the browser sends the file straight to file storage (storage/), so
  it's never in a request to us. Until /finish has checked its size and its
  first bytes (a real PDF, PNG or JPEG, the type it claimed) it isn't shown,
  but it already counts towards the company's 200 MB, so many unfinished
  uploads can't get round the limit. Uploads never finished are cleaned up
  when the company next starts one.
*/

const BASE = '/v1/certifications'

const FileSchema = z
  .object({
    id: z.string(),
    kind: z.enum(FILE_KINDS),
    fileName: z.string(),
    contentType: z.string(),
    size: z.number().int(),
    createdAt: z.string(),
    createdBy: PersonSchema,
  })
  .openapi('CertificationFile')

const CertificationSchema = z
  .object({
    id: z.string(),
    programme: z.literal('cosiri'),
    /** COSIRI-24 or COSIRI-10 */
    version: z.enum(['cosiri_24', 'cosiri_10']),
    level: z.number().int().nullable(),
    score: z.number().nullable(),
    reference: z.string().nullable(),
    site: z.string().nullable(),
    assessorName: z.string().nullable(),
    assessorId: z.string().nullable(),
    assessorOrganisation: z.string().nullable(),
    assessedOn: z.string(),
    issuedOn: z.string().nullable(),
    validUntil: z.string().nullable(),
    notes: z.string().nullable(),
    revision: z.number().int(),
    archivedAt: z.string().nullable(),
    archivedBy: PersonSchema,
    createdAt: z.string(),
    createdBy: PersonSchema,
    updatedAt: z.string(),
    updatedBy: PersonSchema,
    files: z.array(FileSchema),
  })
  .openapi('Certification')

const optionalText = z
  .string()
  .nullable()
  .transform((value) => value?.trim() || null)

const DetailsSchema = z.object({
  version: z.string(),
  level: z.number().nullable(),
  score: z.number().nullable(),
  reference: optionalText,
  site: optionalText,
  assessorName: optionalText,
  assessorId: optionalText,
  assessorOrganisation: optionalText,
  assessedOn: z.string(),
  issuedOn: z.string().nullable().transform((value) => value || null),
  validUntil: z.string().nullable().transform((value) => value || null),
  notes: optionalText,
})

const idParam = z.object({ id: z.uuid().openapi({ param: { name: 'id', in: 'path' } }) })
const fileParam = idParam.extend({ fileId: z.uuid().openapi({ param: { name: 'fileId', in: 'path' } }) })

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
})
const body = <T extends z.ZodType>(schema: T) => ({ body: { content: { 'application/json': { schema } } } })
const common = {
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed, or no active company'),
}
const one = json(CertificationSchema, 'The certification')

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Certifications'],
  summary: "The company's current or archived certifications",
  request: {
    query: z.object({
      archived: z.enum(['true', 'false']).optional(),
      cursor: z.string().max(200).optional(),
    }),
  },
  responses: {
    200: json(
      z.object({
        items: z.array(CertificationSchema),
        nextCursor: z.string().nullable(),
        counts: z.object({ current: z.number().int(), archived: z.number().int() }),
        /** Whether this server takes uploads at all */
        uploads: z.boolean(),
        storage: z.object({ used: z.number().int(), limit: z.number().int() }),
      }),
      'One page',
    ),
    400: errorResponse('Invalid cursor'),
    ...common,
  },
})

const createCertRoute = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Certifications'],
  summary: 'Add a COSIRI assessment (Admin, Manager)',
  request: body(DetailsSchema),
  responses: { 201: one, 400: errorResponse('Invalid details'), 409: errorResponse('Too many'), ...common },
})

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{id}`,
  tags: ['Certifications'],
  summary: 'One certification with its files',
  request: { params: idParam },
  responses: { 200: one, 404: errorResponse('Not found'), ...common },
})

const patchRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{id}`,
  tags: ['Certifications'],
  summary: "Change a certification's details (Admin, Manager)",
  request: { params: idParam, ...body(DetailsSchema.extend({ revision: z.number().int() })) },
  responses: {
    200: one,
    400: errorResponse('Invalid details'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile (certification_changed), or archived'),
    ...common,
  },
})

const stateRoute = (action: 'archive' | 'restore') =>
  createRoute({
    method: 'post',
    path: `${BASE}/{id}/${action}`,
    tags: ['Certifications'],
    summary: action === 'archive' ? 'Archive a certification (Admin, Manager)' : 'Restore an archived certification (Admin, Manager)',
    request: { params: idParam },
    responses: { 200: one, 404: errorResponse('Not found'), ...common },
  })

const deleteRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{id}`,
  tags: ['Certifications'],
  summary: 'Delete an archived certification and its files for good (Admin)',
  request: { params: idParam },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Deleted'),
    404: errorResponse('Not found'),
    409: errorResponse('Not archived'),
    503: errorResponse("File storage isn't answering"),
    ...common,
  },
})

const startUploadRoute = createRoute({
  method: 'post',
  path: `${BASE}/{id}/files`,
  tags: ['Certifications'],
  summary: 'Start uploading a file: where to PUT it (Admin, Manager)',
  request: {
    params: idParam,
    ...body(
      z.object({
        kind: z.enum(FILE_KINDS),
        fileName: z.string().min(1).max(1_000),
        size: z.number().int().min(0),
        /** What the browser says it is; the name's extension decides when it says nothing */
        contentType: z.string().max(200).nullable().optional(),
      }),
    ),
  },
  responses: {
    201: json(
      z.object({
        file: FileSchema,
        upload: z.object({ url: z.string(), method: z.literal('PUT'), headers: z.record(z.string(), z.string()) }),
      }),
      'The file (not shown until finished) and where to send it',
    ),
    400: errorResponse('File refused (size, type)'),
    404: errorResponse('Not found'),
    409: errorResponse("Archived, too many files, or the company's storage is full"),
    503: errorResponse('Uploads are off on this server, or file storage is not answering'),
    ...common,
  },
})

const finishRoute = createRoute({
  method: 'post',
  path: `${BASE}/{id}/files/{fileId}/finish`,
  tags: ['Certifications'],
  summary: 'Check an uploaded file; then it is shown (Admin, Manager)',
  request: { params: fileParam },
  responses: {
    200: json(FileSchema, 'Checked and shown'),
    400: errorResponse('Not the file announced (removed)'),
    404: errorResponse('Not found'),
    409: errorResponse('The file has not arrived (yet)'),
    503: errorResponse("File storage isn't answering"),
    ...common,
  },
})

const deleteFileRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{id}/files/{fileId}`,
  tags: ['Certifications'],
  summary: 'Remove a file (Admin; an unfinished upload: Admin, Manager)',
  request: { params: fileParam },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Removed'),
    404: errorResponse('Not found'),
    503: errorResponse("File storage isn't answering"),
    ...common,
  },
})

const downloadRoute = createRoute({
  method: 'get',
  path: `${BASE}/{id}/files/{fileId}/download`,
  tags: ['Certifications'],
  summary: 'Open or download a file: a redirect to a short-lived address',
  request: { params: fileParam, query: z.object({ inline: z.enum(['true', 'false']).optional() }) },
  responses: {
    302: { description: 'To the file (valid for 10 minutes)' },
    404: errorResponse('Not found'),
    503: errorResponse('Uploads are off on this server, or file storage is not answering'),
    ...common,
  },
})

const historyRoute = createRoute({
  method: 'get',
  path: `${BASE}/history`,
  tags: ['Certifications'],
  summary: 'Who added, changed, archived or deleted what, newest first',
  request: { query: z.object({ cursor: z.string().max(200).optional() }) },
  responses: {
    200: json(
      z.object({
        items: z.array(
          z.object({
            id: z.string(),
            action: z.string(),
            actor: PersonSchema,
            createdAt: z.string(),
            certificationId: z.string().nullable(),
            details: z.record(z.string(), z.unknown()),
          }),
        ),
        nextCursor: z.string().nullable(),
      }),
      'One page',
    ),
    400: errorResponse('Invalid cursor'),
    ...common,
  },
})

const notFound = { error: { code: 'not_found', message: 'This certification no longer exists.' } }
const fileNotFound = { error: { code: 'not_found', message: 'This file no longer exists.' } }
const uploadsOff = { error: { code: 'uploads_off', message: "File uploads aren't set up on this server." } }
const storageDown = {
  error: { code: 'storage_unavailable', message: "File storage isn't answering. Try again in a moment." },
}

/** Unfinished uploads older than their address (2 hours) plus a margin can never finish */
const STALE_UPLOAD_MS = (UPLOAD_SECONDS + 30 * 60) * 1000
const HISTORY_PAGE = 20

/** The details as sent, checked with the same rules the form shows */
function parseDetails(raw: z.infer<typeof DetailsSchema>) {
  const input = raw as CosiriInput
  const problem = cosiriProblem(input, latestToday())
  return problem ? { problem: problem.message } : { input }
}

export function certificationRoutes({ db, auth, files }: { db: Database; auth: Auth; files: FileStorage | null }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  app.use(BASE, requireSession(auth), requireCompany(db))
  app.use(`${BASE}/*`, requireSession(auth), requireCompany(db))

  type C = Context<{ Variables: CompanyVariables }>
  const allowed = (c: C, action: 'update' | 'delete') => can(c.var.company.role, 'certifications', action)

  /** Storage failures are a 503 with a plain message; anything else is a real error */
  function storageFailed(c: C, error: unknown) {
    if (!(error instanceof StorageError)) throw error
    console.error(`[${(c.var as { requestId?: string }).requestId ?? '-'}] file storage: ${error.message}`)
    return c.json(storageDown, 503)
  }

  app.openapi(listRoute, async (c) => {
    const companyId = c.var.company.id
    const { archived, cursor } = c.req.valid('query')
    const [page, counts, used] = await Promise.all([
      listCertifications(db, companyId, { archived: archived === 'true', cursor }),
      certificationCounts(db, companyId),
      storageUsed(db, companyId),
    ])
    if (!page) return c.json(invalid('Invalid cursor.'), 400)
    return c.json({ ...page, counts, uploads: files !== null, storage: { used, limit: FILE_LIMITS.companyBytes } }, 200)
  })

  app.openapi(createCertRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const parsed = parseDetails(c.req.valid('json'))
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const companyId = c.var.company.id
    const userId = c.var.user.id

    const row = await db.transaction(async (tx) => {
      await lockCompanyFiles(tx, companyId)
      const counts = await certificationCounts(tx, companyId)
      if (counts.current + counts.archived >= CERTIFICATION_LIMITS.perCompany) return null
      const [created] = await tx
        .insert(certifications)
        .values({ organizationId: companyId, programme: 'cosiri', ...detailsOf(parsed.input), createdBy: userId, updatedBy: userId })
        .returning()
      await recordEvent(tx, { companyId, certificationId: created!.id, action: 'created', actorId: userId, details: snapshot(created!) })
      return created!
    })
    if (!row) {
      return c.json(
        { error: { code: 'too_many', message: `A company can keep ${CERTIFICATION_LIMITS.perCompany} certifications. Delete archived ones first.` } },
        409,
      )
    }
    const [certification] = await withFiles(db, companyId, [row])
    return c.json(certification!, 201)
  })

  app.openapi(historyRoute, async (c) => {
    const { cursor } = c.req.valid('query')
    const after = cursor ? decodeHistoryCursor(cursor) : null
    if (cursor && !after) return c.json(invalid('Invalid cursor.'), 400)
    const rows = await db
      .select({
        id: certificationEvents.id,
        action: certificationEvents.action,
        createdAt: certificationEvents.createdAt,
        createdAtText: sql<string>`${certificationEvents.createdAt}::text`,
        certificationId: certificationEvents.certificationId,
        details: certificationEvents.details,
        actorId: users.id,
        actorName: users.name,
      })
      .from(certificationEvents)
      .leftJoin(users, eq(users.id, certificationEvents.actorId))
      .where(
        and(
          eq(certificationEvents.organizationId, c.var.company.id),
          after
            ? sql`(${certificationEvents.createdAt}, ${certificationEvents.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(certificationEvents.createdAt), desc(certificationEvents.id))
      .limit(HISTORY_PAGE + 1)
    const page = rows.slice(0, HISTORY_PAGE)
    const last = page.at(-1)
    return c.json(
      {
        items: page.map((row) => ({
          id: row.id,
          action: row.action,
          actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '' } : null,
          createdAt: row.createdAt.toISOString(),
          certificationId: row.certificationId,
          details: row.details,
        })),
        nextCursor: rows.length > HISTORY_PAGE && last ? encodeHistoryCursor(last.createdAtText, last.id) : null,
      },
      200,
    )
  })

  app.openapi(getRoute, async (c) => {
    const certification = await readCertification(db, c.var.company.id, c.req.valid('param').id)
    return certification ? c.json(certification, 200) : c.json(notFound, 404)
  })

  app.openapi(patchRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const { revision, ...raw } = c.req.valid('json')
    const parsed = parseDetails(raw)
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      const current = await findCertification(tx, companyId, id, { lock: true })
      if (!current) return { status: 404 as const }
      if (current.archivedAt) return { status: 'archived' as const }
      if (current.version !== revision) return { status: 'changed' as const, row: current }
      const changed = changedFields(inputOf(current), parsed.input)
      if (changed.length === 0) return { status: 'same' as const, row: current }
      const [updated] = await tx
        .update(certifications)
        .set({ ...detailsOf(parsed.input), version: current.version + 1, updatedAt: sql`now()`, updatedBy: userId })
        .where(eq(certifications.id, id))
        .returning()
      await recordEvent(tx, {
        companyId,
        certificationId: id,
        action: 'updated',
        actorId: userId,
        details: { ...snapshot(updated!), changed },
      })
      return { status: 'saved' as const, row: updated! }
    })

    if (result.status === 404) return c.json(notFound, 404)
    if (result.status === 'archived') {
      return c.json({ error: { code: 'archived', message: 'Restore this certification before changing it.' } }, 409)
    }
    if (result.status === 'changed') {
      return c.json(
        { error: { code: 'certification_changed', message: 'Someone changed this certification meanwhile. Check their changes and try again.' } },
        409,
      )
    }
    const [certification] = await withFiles(db, companyId, [result.row])
    return c.json(certification!, 200)
  })

  for (const action of ['archive', 'restore'] as const) {
    app.openapi(stateRoute(action), async (c) => {
      if (!allowed(c, 'update')) return c.json(forbidden, 403)
      const companyId = c.var.company.id
      const id = c.req.valid('param').id
      const userId = c.var.user.id
      const row = await db.transaction(async (tx) => {
        const current = await findCertification(tx, companyId, id, { lock: true })
        if (!current) return null
        // Already as asked (a double click, or someone else did it): nothing to do
        if (Boolean(current.archivedAt) === (action === 'archive')) return current
        const [updated] = await tx
          .update(certifications)
          .set(
            action === 'archive'
              ? { archivedAt: sql`now()`, archivedBy: userId, version: current.version + 1 }
              : { archivedAt: null, archivedBy: null, version: current.version + 1 },
          )
          .where(eq(certifications.id, id))
          .returning()
        await recordEvent(tx, {
          companyId,
          certificationId: id,
          action: action === 'archive' ? 'archived' : 'restored',
          actorId: userId,
          details: snapshot(updated!),
        })
        return updated!
      })
      if (!row) return c.json(notFound, 404)
      const [certification] = await withFiles(db, companyId, [row])
      return c.json(certification!, 200)
    })
  }

  app.openapi(deleteRoute, async (c) => {
    if (!allowed(c, 'delete')) return c.json(forbidden, 403)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    try {
      const result = await db.transaction(async (tx) => {
        const current = await findCertification(tx, companyId, id, { lock: true })
        if (!current) return 404 as const
        if (!current.archivedAt) return 'not_archived' as const
        const stored = await tx
          .select({ key: certificationFiles.storageKey, fileName: certificationFiles.fileName })
          .from(certificationFiles)
          .where(and(eq(certificationFiles.organizationId, companyId), eq(certificationFiles.certificationId, id)))
        // Files first: if storage fails, the transaction is undone and nothing is half deleted
        if (stored.length) {
          if (!files) throw new StorageError('File storage is off, but the certification has files')
          await files.delete(stored.map((file) => file.key))
        }
        await tx.delete(certifications).where(eq(certifications.id, id))
        await recordEvent(tx, {
          companyId,
          certificationId: null,
          action: 'deleted',
          actorId: userId,
          details: { ...snapshot(current), deletedId: id, files: stored.length },
        })
        return 'deleted' as const
      })
      if (result === 404) return c.json(notFound, 404)
      if (result === 'not_archived') {
        return c.json({ error: { code: 'not_archived', message: 'Archive this certification before deleting it.' } }, 409)
      }
      return c.json({ deleted: true as const }, 200)
    } catch (error) {
      return storageFailed(c, error)
    }
  })

  app.openapi(startUploadRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    if (!files) return c.json(uploadsOff, 503)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const request = c.req.valid('json')
    const fileName = cleanFileName(request.fileName)
    const contentType = isFileType(request.contentType) ? request.contentType : fileTypeFromName(fileName)
    const announced = { name: fileName, size: request.size, type: contentType }
    const problem = fileProblem(announced, 0)
    if (problem) return c.json({ error: { code: 'file_refused', message: problem } }, 400)

    try {
      await removeStaleUploads(db, files, companyId)
    } catch (error) {
      return storageFailed(c, error)
    }

    const fileId = randomUUID()
    const key = storageKey(companyId, fileId)
    const result = await db.transaction(async (tx) => {
      const certification = await findCertification(tx, companyId, id, { lock: true })
      if (!certification) return { status: 404 as const }
      if (certification.archivedAt) return { status: 409 as const, code: 'archived', message: 'Restore this certification before adding files.' }
      await lockCompanyFiles(tx, companyId)
      // Only the company's total can be the problem now (the file itself was checked above)
      const full = fileProblem(announced, await storageUsed(tx, companyId))
      if (full) return { status: 409 as const, code: 'storage_full', message: full }
      const [{ count } = { count: 0 }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(certificationFiles)
        .where(and(eq(certificationFiles.organizationId, companyId), eq(certificationFiles.certificationId, id)))
      if (count >= FILE_LIMITS.filesPerCertification) {
        return { status: 409 as const, code: 'too_many_files', message: `A certification can have ${FILE_LIMITS.filesPerCertification} files.` }
      }
      const [file] = await tx
        .insert(certificationFiles)
        .values({
          id: fileId,
          organizationId: companyId,
          certificationId: id,
          storageKey: key,
          kind: request.kind,
          fileName,
          contentType: contentType!,
          size: request.size,
          createdBy: userId,
        })
        .returning()
      return { status: 201 as const, file: file! }
    })
    if (result.status === 404) return c.json(notFound, 404)
    if (result.status !== 201) return c.json({ error: { code: result.code, message: result.message } }, result.status)

    try {
      const upload = await files.createUpload(key, { contentType: result.file.contentType, size: result.file.size })
      return c.json(
        {
          file: {
            id: fileId,
            kind: request.kind,
            fileName,
            contentType: result.file.contentType,
            size: result.file.size,
            createdAt: result.file.createdAt.toISOString(),
            createdBy: { id: userId, name: c.var.user.name },
          },
          upload: { ...upload, method: 'PUT' as const },
        },
        201,
      )
    } catch (error) {
      // No address, no upload: give the space back
      await db.delete(certificationFiles).where(eq(certificationFiles.id, fileId))
      return storageFailed(c, error)
    }
  })

  app.openapi(finishRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    if (!files) return c.json(uploadsOff, 503)
    const companyId = c.var.company.id
    const { id, fileId } = c.req.valid('param')
    const [found] = await db
      .select({ file: certificationFiles, creatorName: users.name })
      .from(certificationFiles)
      .leftJoin(users, eq(users.id, certificationFiles.createdBy))
      .where(
        and(
          eq(certificationFiles.organizationId, companyId),
          eq(certificationFiles.certificationId, id),
          eq(certificationFiles.id, fileId),
        ),
      )
    if (!found) return c.json(fileNotFound, 404)
    const { file, creatorName } = found
    const answer = (row: typeof file) => ({
      id: row.id,
      kind: row.kind as (typeof FILE_KINDS)[number],
      fileName: row.fileName,
      contentType: row.contentType,
      size: row.size,
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy ? { id: row.createdBy, name: creatorName ?? '' } : null,
    })
    if (file.status === 'ready') return c.json(answer(file), 200)

    let stored
    try {
      stored = await files.inspect(file.storageKey, FILE_SIGNATURE_BYTES)
    } catch (error) {
      return storageFailed(c, error)
    }
    if (!stored) {
      return c.json({ error: { code: 'not_uploaded', message: "The file hasn't arrived. Try uploading it again." } }, 409)
    }
    const realType = fileTypeOf(stored.head)
    if (stored.size !== file.size || realType !== file.contentType) {
      // Not what was announced: it never becomes visible, and its space is given back
      try {
        await files.delete([file.storageKey])
      } catch (error) {
        return storageFailed(c, error)
      }
      await db.delete(certificationFiles).where(and(eq(certificationFiles.id, fileId), eq(certificationFiles.status, 'uploading')))
      const message =
        stored.size !== file.size
          ? 'The file changed while it was being uploaded. Try again.'
          : realType
            ? `This file is really a ${FILE_TYPES[realType].label}, not what its name says. Rename it or save it again as a ${FILE_TYPES[file.contentType as keyof typeof FILE_TYPES]?.label ?? 'PDF'}.`
            : 'This is not a real PDF, PNG or JPEG file. Save it again as a PDF and upload that.'
      return c.json({ error: { code: 'file_invalid', message } }, 400)
    }

    const ready = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(certificationFiles)
        .set({ status: 'ready' })
        .where(and(eq(certificationFiles.id, fileId), eq(certificationFiles.status, 'uploading')))
        .returning()
      if (!updated) return null
      const certification = await findCertification(tx, companyId, id)
      await recordEvent(tx, {
        companyId,
        certificationId: id,
        action: 'file_added',
        actorId: c.var.user.id,
        details: { ...(certification ? snapshot(certification) : {}), fileName: updated.fileName, kind: updated.kind },
      })
      return updated
    })
    // Finished twice at the same moment: the other request made it ready
    return ready ? c.json(answer(ready), 200) : c.json(answer({ ...file, status: 'ready' }), 200)
  })

  app.openapi(deleteFileRoute, async (c) => {
    const companyId = c.var.company.id
    const { id, fileId } = c.req.valid('param')
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    try {
      const result = await db.transaction(async (tx) => {
        const [file] = await tx
          .select()
          .from(certificationFiles)
          .where(
            and(
              eq(certificationFiles.organizationId, companyId),
              eq(certificationFiles.certificationId, id),
              eq(certificationFiles.id, fileId),
            ),
          )
          .for('update')
        if (!file) return 404 as const
        // A checked file is removed for good only by an Admin; an unfinished upload by whoever may upload
        if (file.status === 'ready' && !allowed(c, 'delete')) return 403 as const
        if (!files) throw new StorageError('File storage is off, but the certification has files')
        await files.delete([file.storageKey])
        await tx.delete(certificationFiles).where(eq(certificationFiles.id, fileId))
        if (file.status === 'ready') {
          const certification = await findCertification(tx, companyId, id)
          await recordEvent(tx, {
            companyId,
            certificationId: id,
            action: 'file_removed',
            actorId: c.var.user.id,
            details: { ...(certification ? snapshot(certification) : {}), fileName: file.fileName, kind: file.kind },
          })
        }
        return 200 as const
      })
      if (result === 404) return c.json(fileNotFound, 404)
      if (result === 403) return c.json(forbidden, 403)
      return c.json({ deleted: true as const }, 200)
    } catch (error) {
      return storageFailed(c, error)
    }
  })

  app.openapi(downloadRoute, async (c) => {
    if (!files) return c.json(uploadsOff, 503)
    const { id, fileId } = c.req.valid('param')
    const [file] = await db
      .select()
      .from(certificationFiles)
      .where(
        and(
          eq(certificationFiles.organizationId, c.var.company.id),
          eq(certificationFiles.certificationId, id),
          eq(certificationFiles.id, fileId),
          eq(certificationFiles.status, 'ready'),
        ),
      )
    if (!file) return c.json(fileNotFound, 404)
    try {
      const url = await files.downloadUrl(file.storageKey, {
        fileName: file.fileName,
        contentType: file.contentType,
        inline: c.req.valid('query').inline === 'true',
      })
      return c.redirect(url, 302)
    } catch (error) {
      return storageFailed(c, error)
    }
  })

  return app
}

/** Uploads started long ago and never finished: their address has expired, so they never will be */
async function removeStaleUploads(db: Database, files: FileStorage, companyId: string) {
  const stale = await db
    .select({ id: certificationFiles.id, key: certificationFiles.storageKey })
    .from(certificationFiles)
    .where(
      and(
        eq(certificationFiles.organizationId, companyId),
        eq(certificationFiles.status, 'uploading'),
        sql`${certificationFiles.createdAt} < now() - make_interval(secs => ${STALE_UPLOAD_MS / 1000})`,
      ),
    )
  if (stale.length === 0) return
  await files.delete(stale.map((file) => file.key))
  await db.delete(certificationFiles).where(
    and(
      eq(certificationFiles.organizationId, companyId),
      eq(certificationFiles.status, 'uploading'),
      inArray(
        certificationFiles.id,
        stale.map((file) => file.id),
      ),
    ),
  )
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const encodeHistoryCursor = (createdAt: string, id: string) => Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
function decodeHistoryCursor(cursor: string): [string, string] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}(:\d{2})?$/.test(String(value[0])) &&
      UUID.test(String(value[1]))
    ) {
      return value as [string, string]
    }
  } catch {
    // invalid: below
  }
  return null
}
