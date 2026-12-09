import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'

/*
  Disclosure reports. Today: SEDG (Capital Markets Malaysia's Simplified ESG
  Disclosure Guide), one per company per calendar year. The fields are defined
  in @hub/shared/sedg; `answers` holds only what people entered, by field key
  (a figure calculated from the company's entries is NOT stored: it's worked
  out when the report is read, so it always matches the verified entries,
  until someone enters their own value, which then wins).
*/
export const sedgReports = pgTable(
  'sedg_reports',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: smallint().notNull(),
    /** basic | intermediate | advanced (which disclosures the report includes) */
    level: text().notNull().default('basic'),
    /** kWh | MWh | GJ: the unit the energy disclosures are shown and printed in (stored values are always kWh) */
    energyUnit: text().notNull().default('kWh'),
    /** { [fieldKey]: number | string }, validated by the API against @hub/shared/sedg */
    answers: jsonb().$type<Record<string, string | number>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** The last change (a field or the level) and who made it */
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('sedg_reports_company_year_unique').on(table.organizationId, table.year),
    check('sedg_reports_level_check', sql`${table.level} in ('basic', 'intermediate', 'advanced')`),
    check('sedg_reports_energy_unit_check', sql`${table.energyUnit} in ('kWh', 'MWh', 'GJ')`),
    check('sedg_reports_year_check', sql`${table.year} between 1990 and 2100`),
  ],
)

/*
  The report's history: who changed what and when. Autosave sends a change a
  moment after someone stops typing, so one row per save would flood this
  table; instead a person's saves within 15 minutes of each other are merged
  into one row ("Aisyah edited E2.1, E3.1 between 14:05 and 14:20").
*/
export const sedgReportEdits = pgTable(
  'sedg_report_edits',
  {
    id: uuid().primaryKey().defaultRandom(),
    reportId: uuid()
      .notNull()
      .references(() => sedgReports.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** What changed: disclosure codes ("E2.1"), "General" or "Level" */
    changed: text().array().notNull(),
  },
  (table) => [
    // The history list (newest first, keyset pages) and "this person's last edit" (to merge into)
    index('sedg_report_edits_report_idx').on(table.reportId, table.endedAt.desc(), table.id.desc()),
  ],
)

/*
  ESG Ready (MITI's ESG readiness self-assessment), one per company per
  calendar year. The questions are in @hub/shared/esg-ready; `answers` holds
  what people chose ({ [fieldKey]: optionId | optionIds[] | text }). The score
  is worked out from the answers, never stored.
*/
export const esgReadyReports = pgTable(
  'esg_ready_reports',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: smallint().notNull(),
    answers: jsonb().$type<Record<string, string | string[]>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('esg_ready_reports_company_year_unique').on(table.organizationId, table.year),
    check('esg_ready_reports_year_check', sql`${table.year} between 1990 and 2100`),
  ],
)

/** Its history, merged per person like sedgReportEdits; `changed` holds question numbers ("Q8") */
export const esgReadyReportEdits = pgTable(
  'esg_ready_report_edits',
  {
    id: uuid().primaryKey().defaultRandom(),
    reportId: uuid()
      .notNull()
      .references(() => esgReadyReports.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    changed: text().array().notNull(),
  },
  (table) => [index('esg_ready_report_edits_report_idx').on(table.reportId, table.endedAt.desc(), table.id.desc())],
)

/*
  IFRS S1 and S2 reports, one per company per financial year. `year` is the
  calendar year the financial year ENDS in (FY2026 = ending in 2026); the
  report keeps its own start and end dates, so changing the company's year end
  later never moves an existing report.

  The questions, report types and reliefs are in @hub/shared/ifrs. `answers`
  holds what people entered, by "<section>.<question>": { value } or
  { notApplicable: reason }. Which questions are asked, and where each section
  stands, is worked out from them, never stored.
*/
type IfrsStoredAnswer = { value: string | string[] | number } | { notApplicable: string }

export const ifrsReports = pgTable(
  'ifrs_reports',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: smallint().notNull(),
    periodStart: date({ mode: 'string' }).notNull(),
    periodEnd: date({ mode: 'string' }).notNull(),
    /** starter | s2 */
    type: text().notNull(),
    /** group_1 | group_2 | group_3 | voluntary */
    nsrfGroup: text().notNull(),
    /** The company's first report under IFRS S1 and S2 (some reliefs only apply then) */
    firstReport: boolean().notNull(),
    /** The transition reliefs used, each with the reason the report states */
    reliefs: jsonb().$type<{ relief: string; reason: string }[]>().notNull().default([]),
    /** IFRS_LIST_VERSION of the question list when the report was started */
    listVersion: text().notNull(),
    answers: jsonb().$type<Record<string, IfrsStoredAnswer>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('ifrs_reports_company_year_unique').on(table.organizationId, table.year),
    check('ifrs_reports_year_check', sql`${table.year} between 1990 and 2100`),
    check('ifrs_reports_type_check', sql`${table.type} in ('starter', 's2')`),
    check('ifrs_reports_nsrf_group_check', sql`${table.nsrfGroup} in ('group_1', 'group_2', 'group_3', 'voluntary')`),
    check('ifrs_reports_period_check', sql`${table.periodStart} < ${table.periodEnd}`),
  ],
)

/*
  A report's sections: the written text, who owns the section and its last
  approval. A row appears the first time anything happens in the section.

  `version` goes up with every change of the section's content (its answers,
  its text, a settings change that alters its questions): approving sends the
  version the person saw, so nobody approves something they haven't seen.
  `text_version` goes up only when the text is saved: a save based on an older
  text is refused instead of overwriting someone else's writing.

  A change after an approval keeps approved_at/approved_by (who approved it
  last) and sets needs_check: the section shows "Check again".
*/
/** The same shape as Fact in apps/api/src/ai/draft.ts */
type IfrsStoredFact = { id: string; label: string; kind: 'figure' | 'text'; value: string }

/**
 * A section's last AI draft (rules: apps/api/src/reports/ifrs-ai.ts). Figures
 * are placeholders ({{F1}}) filled from `facts`. `waiting`: it waits for "Use
 * this" or "Keep mine"; otherwise it's what the current text came from.
 */
export type IfrsAiDraft = {
  paragraphs: { text: string; sources: string[] }[]
  missing: string[]
  facts: IfrsStoredFact[]
  /** A change of the text ("Change with AI") rather than a new draft */
  revision: boolean
  model: string
  draftedAt: string
  draftedBy: string | null
  waiting: boolean
}

export const ifrsSections = pgTable(
  'ifrs_sections',
  {
    reportId: uuid()
      .notNull()
      .references(() => ifrsReports.id, { onDelete: 'cascade' }),
    /** IFRS_SECTIONS id in @hub/shared/ifrs */
    sectionId: text().notNull(),
    text: text().notNull().default(''),
    textVersion: integer().notNull().default(0),
    version: integer().notNull().default(0),
    /** The person working on it (like an assignee in an issue tracker); anyone can set it */
    assigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp({ withTimezone: true }),
    approvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    needsCheck: boolean().notNull().default(false),
    /** The last AI draft; null when there's none (or it was dismissed) */
    aiDraft: jsonb().$type<IfrsAiDraft>(),
    /**
     * The calculated figures the text was last checked against: set when an AI
     * draft goes in and when the section is approved. When the company's
     * figures differ, an approved section has to be checked again.
     */
    figures: jsonb().$type<IfrsStoredFact[]>(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [primaryKey({ columns: [table.reportId, table.sectionId] })],
)

/**
 * Its history, merged per person like sedgReportEdits. `changed`: a section id
 * (its answers), "<section>:text", "<section>:assigned", "<section>:approved",
 * "settings" or "created".
 */
export const ifrsReportEdits = pgTable(
  'ifrs_report_edits',
  {
    id: uuid().primaryKey().defaultRandom(),
    reportId: uuid()
      .notNull()
      .references(() => ifrsReports.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    changed: text().array().notNull(),
  },
  (table) => [index('ifrs_report_edits_report_idx').on(table.reportId, table.endedAt.desc(), table.id.desc())],
)
