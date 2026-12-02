import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'

/*
  The written emissions summary on the dashboard, at most one per company and
  year (rules: apps/api/src/summaries/store.ts).

  A text never contains a calculated figure, only its placeholder ({{F1}}). The
  row keeps the facts it was written from (`facts`), so it always reads the
  way it was checked, and a fingerprint of them, so the app can tell when the
  figures have changed since.
*/

/** The same shapes as Fact and DraftParagraph in apps/api/src/ai/draft.ts */
type StoredFact = { id: string; label: string; kind: 'figure' | 'text'; value: string }
type StoredParagraph = { text: string; sources: string[] }

/** A new AI draft waiting for "Use this" or "Keep mine": it never replaces a text by itself */
export type SummaryProposal = {
  language: 'en' | 'ms'
  paragraphs: StoredParagraph[]
  missing: string[]
  facts: StoredFact[]
  fingerprint: string
}

export const emissionSummaries = pgTable(
  'emission_summaries',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: smallint().notNull(),
    /** en | ms */
    language: text().$type<'en' | 'ms'>().notNull(),
    paragraphs: jsonb().$type<StoredParagraph[]>().notNull(),
    /** What the AI said is missing; cleared when someone edits the text */
    missing: jsonb().$type<string[]>().notNull().default([]),
    facts: jsonb().$type<StoredFact[]>().notNull(),
    fingerprint: text().notNull(),
    /**
     * Labels of facts whose words changed at the last "Update figures" (e.g.
     * another largest source): the text may not fit them any more, so someone
     * has to check it before approving.
     */
    changedFacts: jsonb().$type<string[]>().notNull().default([]),
    proposal: jsonb().$type<SummaryProposal>(),
    /** null: to review. Any change of the text or its figures clears it. */
    approvedAt: timestamp({ withTimezone: true }),
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Goes up with every change: a change based on an older version is refused */
    version: integer().notNull().default(1),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('emission_summaries_company_year_unique').on(table.organizationId, table.year),
    check('emission_summaries_year_check', sql`${table.year} between 1990 and 2100`),
    check('emission_summaries_language_check', sql`${table.language} in ('en', 'ms')`),
  ],
)

/** Who drafted, edited and approved a summary, and when. Not the texts. */
export const emissionSummaryEvents = pgTable(
  'emission_summary_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    summaryId: uuid()
      .notNull()
      .references(() => emissionSummaries.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** drafted | draft_used | draft_declined | edited | figures_updated | approved */
    action: text().notNull(),
    /** drafted: { language, revision, provider, model }; approved: { confirmed: how many highlighted points were ticked } */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // Newest first, keyset pages
  (table) => [index('emission_summary_events_idx').on(table.summaryId, table.createdAt.desc(), table.id.desc())],
)
