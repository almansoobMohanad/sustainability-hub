import { and, desc, eq, inArray, sql, type Database } from '@hub/db'
import { certificationEvents, certificationFiles, certifications, users, type CertificationDetails } from '@hub/db/schema'
import type { CosiriInput, FileKind } from '@hub/shared/certifications'
import type { Transaction } from '../reports/report-history'

/*
  A company's certifications (COSIRI assessments) and their files, in the
  database. Every query is limited to one company. Files themselves are in
  file storage (storage/), never here: these rows only say where.
*/

export type Person = { id: string; name: string } | null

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
  /** Goes up with every change of the details; a change must send the one it was based on */
  revision: number
  archivedAt: string | null
  archivedBy: Person
  createdAt: string
  createdBy: Person
  updatedAt: string
  updatedBy: Person
  /** Checked files only (not ones still uploading), oldest first */
  files: CertificationFile[]
}

type Row = typeof certifications.$inferSelect

/** "Today" as late as anywhere on Earth (UTC+14), so nobody's today counts as the future */
export function latestToday(now = new Date()) {
  return new Date(now.getTime() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export const lockCompanyFiles = (tx: Transaction, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub:certification-files:${companyId}`}, 0))`)

/** The details as stored */
export function detailsOf(input: CosiriInput) {
  return {
    details: { version: input.version, level: input.level, score: input.score } satisfies CertificationDetails,
    reference: input.reference,
    site: input.site,
    assessorName: input.assessorName,
    assessorId: input.assessorId,
    assessorOrganisation: input.assessorOrganisation,
    assessedOn: input.assessedOn,
    issuedOn: input.issuedOn,
    validUntil: input.validUntil,
    notes: input.notes,
  }
}

export function inputOf(row: Row): CosiriInput {
  return {
    version: row.details.version as CosiriInput['version'],
    level: row.details.level,
    score: row.details.score,
    reference: row.reference,
    site: row.site,
    assessorName: row.assessorName,
    assessorId: row.assessorId,
    assessorOrganisation: row.assessorOrganisation,
    assessedOn: row.assessedOn,
    issuedOn: row.issuedOn,
    validUntil: row.validUntil,
    notes: row.notes,
  }
}

/** Which details differ (field names, for the history) */
export function changedFields(before: CosiriInput, after: CosiriInput) {
  return (Object.keys(after) as (keyof CosiriInput)[]).filter((key) => before[key] !== after[key])
}

/** What the history keeps about a certification, so it can still name one that was deleted */
export function snapshot(row: Pick<Row, 'details' | 'assessedOn' | 'reference'>) {
  return { version: row.details.version, assessedOn: row.assessedOn, reference: row.reference }
}

export async function recordEvent(
  tx: Transaction | Database,
  event: {
    companyId: string
    certificationId: string | null
    action: 'created' | 'updated' | 'archived' | 'restored' | 'deleted' | 'file_added' | 'file_removed'
    actorId: string
    details: Record<string, unknown>
  },
) {
  await tx.insert(certificationEvents).values({
    organizationId: event.companyId,
    certificationId: event.certificationId,
    action: event.action,
    actorId: event.actorId,
    details: event.details,
  })
}

/** The certifications with these rows, with their checked files and people's names (3 queries) */
export async function withFiles(db: Database | Transaction, companyId: string, rows: Row[]): Promise<Certification[]> {
  if (rows.length === 0) return []
  const files = await db
    .select()
    .from(certificationFiles)
    .where(
      and(
        eq(certificationFiles.organizationId, companyId),
        inArray(
          certificationFiles.certificationId,
          rows.map((row) => row.id),
        ),
        eq(certificationFiles.status, 'ready'),
      ),
    )
    .orderBy(certificationFiles.createdAt, certificationFiles.id)

  const ids = new Set<string>()
  for (const row of rows) for (const id of [row.createdBy, row.updatedBy, row.archivedBy]) if (id) ids.add(id)
  for (const file of files) if (file.createdBy) ids.add(file.createdBy)
  const names = new Map(
    ids.size
      ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...ids]))).map((user) => [
          user.id,
          user.name,
        ])
      : [],
  )
  const person = (id: string | null): Person => (id && names.has(id) ? { id, name: names.get(id)! } : null)

  return rows.map((row) => ({
    id: row.id,
    programme: 'cosiri',
    ...inputOf(row),
    revision: row.version,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    archivedBy: person(row.archivedBy),
    createdAt: row.createdAt.toISOString(),
    createdBy: person(row.createdBy),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: person(row.updatedBy),
    files: files
      .filter((file) => file.certificationId === row.id)
      .map((file) => ({
        id: file.id,
        kind: file.kind as FileKind,
        fileName: file.fileName,
        contentType: file.contentType,
        size: file.size,
        createdAt: file.createdAt.toISOString(),
        createdBy: person(file.createdBy),
      })),
  }))
}

export async function findCertification(db: Database | Transaction, companyId: string, id: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(certifications)
    .where(and(eq(certifications.organizationId, companyId), eq(certifications.id, id)))
  const [row] = lock ? await query.for('update') : await query
  return row ?? null
}

export async function readCertification(db: Database, companyId: string, id: string) {
  const row = await findCertification(db, companyId, id)
  return row ? ((await withFiles(db, companyId, [row]))[0] ?? null) : null
}

const LIST_PAGE = 20
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const encodeCursor = (assessedOn: string, id: string) => Buffer.from(JSON.stringify([assessedOn, id])).toString('base64url')
function decodeCursor(cursor: string): [string, string] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (Array.isArray(value) && value.length === 2 && DATE.test(String(value[0])) && UUID.test(String(value[1]))) {
      return value as [string, string]
    }
  } catch {
    // invalid: below
  }
  return null
}

/** One page of current or archived certifications, newest assessment first; null for an invalid cursor */
export async function listCertifications(
  db: Database,
  companyId: string,
  { archived, cursor }: { archived: boolean; cursor?: string },
) {
  const after = cursor ? decodeCursor(cursor) : null
  if (cursor && !after) return null
  const rows = await db
    .select()
    .from(certifications)
    .where(
      and(
        eq(certifications.organizationId, companyId),
        archived ? sql`${certifications.archivedAt} is not null` : sql`${certifications.archivedAt} is null`,
        after ? sql`(${certifications.assessedOn}, ${certifications.id}) < (${after[0]}::date, ${after[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(certifications.assessedOn), desc(certifications.id))
    .limit(LIST_PAGE + 1)
  const page = rows.slice(0, LIST_PAGE)
  const last = page.at(-1)
  return {
    items: await withFiles(db, companyId, page),
    nextCursor: rows.length > LIST_PAGE && last ? encodeCursor(last.assessedOn, last.id) : null,
  }
}

export async function certificationCounts(db: Database | Transaction, companyId: string) {
  const [row] = await db
    .select({
      current: sql<number>`count(*) filter (where ${certifications.archivedAt} is null)::int`,
      archived: sql<number>`count(*) filter (where ${certifications.archivedAt} is not null)::int`,
    })
    .from(certifications)
    .where(eq(certifications.organizationId, companyId))
  return { current: row?.current ?? 0, archived: row?.archived ?? 0 }
}

/** Bytes a company's files use, archived and still-uploading ones included */
export async function storageUsed(db: Database | Transaction, companyId: string) {
  const [row] = await db
    .select({ used: sql<string>`coalesce(sum(${certificationFiles.size}), 0)::text` })
    .from(certificationFiles)
    .where(eq(certificationFiles.organizationId, companyId))
  return Number(row?.used ?? 0)
}

/** Every file a company has in storage (when the company is deleted) */
export async function companyStorageKeys(db: Database, companyId: string) {
  const rows = await db
    .select({ key: certificationFiles.storageKey })
    .from(certificationFiles)
    .where(eq(certificationFiles.organizationId, companyId))
  return rows.map((row) => row.key)
}
