import { sql } from 'drizzle-orm'
import { bigint, check, date, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'

/*
  A company's certifications (COSIRI assessments for now) and their documents
  (rules: apps/api/src/certifications/, @hub/shared/certifications).

  Files are NEVER stored in the database (the old app's lesson: its list query
  loaded every file). They live in file storage (a folder, or a private
  Supabase Storage bucket) under `storage_key`; this table only knows where.
*/

/** Programme-specific details; for COSIRI: version, star level, overall score */
export type CertificationDetails = { version: string; level: number | null; score: number | null }

export const certifications = pgTable(
  'certifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** 'cosiri' (@hub/shared/certifications CERTIFICATION_PROGRAMMES) */
    programme: text().notNull(),
    details: jsonb().$type<CertificationDetails>().notNull(),
    /** The certificate's or assessment's number (COSIRI: INCIT's assessment number) */
    reference: text(),
    /** Which site or factory */
    site: text(),
    assessorName: text(),
    /** The assessor's own ID (COSIRI: Certified COSIRI Assessor ID) */
    assessorId: text(),
    assessorOrganisation: text(),
    assessedOn: date({ mode: 'string' }).notNull(),
    issuedOn: date({ mode: 'string' }),
    validUntil: date({ mode: 'string' }),
    notes: text(),
    /** Goes up with every change: a change based on an older version is refused */
    version: integer().notNull().default(1),
    /** Archived: off the main list, kept (restorable) */
    archivedAt: timestamp({ withTimezone: true }),
    archivedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    check('certifications_programme_check', sql`${table.programme} in ('cosiri')`),
    // The list: a company's current or archived ones, newest assessment first
    index('certifications_company_list_idx').on(table.organizationId, table.assessedOn.desc(), table.id.desc()),
  ],
)

export const certificationFiles = pgTable(
  'certification_files',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Also here, so a company's storage use is one sum over its own rows */
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    certificationId: uuid()
      .notNull()
      .references(() => certifications.id, { onDelete: 'cascade' }),
    /** Where the file is in file storage: companies/<company>/<file id> */
    storageKey: text().notNull().unique(),
    /** certificate | report | other */
    kind: text().notNull(),
    fileName: text().notNull(),
    /** What the file really is (checked from its first bytes): application/pdf, image/png, image/jpeg */
    contentType: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(),
    /**
     * uploading: the browser was given an upload address, the file isn't
     * checked yet (it counts towards the company's storage meanwhile);
     * ready: checked and shown.
     */
    status: text().notNull().default('uploading'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    check('certification_files_kind_check', sql`${table.kind} in ('certificate', 'report', 'other')`),
    check('certification_files_status_check', sql`${table.status} in ('uploading', 'ready')`),
    check('certification_files_size_check', sql`${table.size} > 0`),
    index('certification_files_certification_idx').on(table.certificationId, table.createdAt),
    index('certification_files_company_idx').on(table.organizationId),
  ],
)

/*
  Who did what (no file contents, no texts of notes). Kept when a
  certification is deleted: `certification_id` becomes null and `details`
  still names it.
*/
export const certificationEvents = pgTable(
  'certification_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    certificationId: uuid().references(() => certifications.id, { onDelete: 'set null' }),
    /** created | updated | archived | restored | deleted | file_added | file_removed */
    action: text().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** What it was about: { label } of the certification, { fileName, kind } of a file, changed fields */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('certification_events_company_idx').on(table.organizationId, table.createdAt.desc(), table.id.desc())],
)
