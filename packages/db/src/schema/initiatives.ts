import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'
import { emissionSources } from './factors'

/*
  Reduction initiatives (rules: @hub/shared/initiatives, apps/api/src/initiatives/).

  What a company plans to do to reach its targets, with the saving people
  expect (an estimate typed in, kg CO2e a year from its start year). It counts
  toward every current target of its scope; nothing links it to a target
  directly. The business-as-usual growth of a target's plan is on the target
  (reduction_targets.bau_growth_percent).
*/

export const reductionInitiatives = pgTable(
  'reduction_initiatives',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text(),
    scope: smallint().notNull(),
    /** Expected saving once it runs, kg CO2e a year */
    kgPerYear: numeric({ mode: 'number' }).notNull(),
    /** The first calendar year it saves */
    startYear: smallint().notNull(),
    /** planned | in_progress | done | cancelled */
    status: text().notNull().default('planned'),
    /** 0-100 */
    progress: smallint().notNull().default(0),
    /** Goes up with every change: a change based on an older version is refused */
    version: integer().notNull().default(1),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    check('reduction_initiatives_scope_check', sql`${table.scope} between 1 and 3`),
    check('reduction_initiatives_kg_check', sql`${table.kgPerYear} > 0`),
    check('reduction_initiatives_year_check', sql`${table.startYear} between 1990 and 2100`),
    check('reduction_initiatives_status_check', sql`${table.status} in ('planned', 'in_progress', 'done', 'cancelled')`),
    check('reduction_initiatives_progress_check', sql`${table.progress} between 0 and 100`),
    // The list: newest first, keyset pages (status and scope filters run on a company's few hundred rows)
    index('reduction_initiatives_company_idx').on(table.organizationId, table.createdAt.desc(), table.id.desc()),
  ],
)

/** The company's emission sources an initiative works on (for people's information; the plan doesn't use them) */
export const reductionInitiativeSources = pgTable(
  'reduction_initiative_sources',
  {
    initiativeId: uuid()
      .notNull()
      .references(() => reductionInitiatives.id, { onDelete: 'cascade' }),
    // An own source deleted for good just drops out of the list
    sourceId: uuid()
      .notNull()
      .references(() => emissionSources.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.initiativeId, table.sourceId] }), index('reduction_initiative_sources_source_idx').on(table.sourceId)],
)

/**
 * The people an initiative is assigned to: they may update its progress,
 * whatever their role. Someone who leaves the company keeps the row but is
 * neither shown nor allowed anything (both check the membership).
 */
export const reductionInitiativeAssignees = pgTable(
  'reduction_initiative_assignees',
  {
    initiativeId: uuid()
      .notNull()
      .references(() => reductionInitiatives.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.initiativeId, table.userId] }),
    // "Assigned to me"
    index('reduction_initiative_assignees_user_idx').on(table.userId),
  ],
)

/*
  Who did what: created, changed, progress updates (with the person's note),
  deleted. Kept when an initiative is deleted: `initiative_id` becomes null and
  `details` still names it.
*/
export const reductionInitiativeEvents = pgTable(
  'reduction_initiative_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    initiativeId: uuid().references(() => reductionInitiatives.id, { onDelete: 'set null' }),
    /** created | updated | progress | deleted */
    action: text().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('reduction_initiative_events_company_idx').on(table.organizationId, table.createdAt.desc(), table.id.desc()),
    index('reduction_initiative_events_initiative_idx').on(table.initiativeId, table.createdAt.desc(), table.id.desc()),
  ],
)
