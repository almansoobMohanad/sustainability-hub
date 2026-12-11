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
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'

/*
  Reduction targets (rules: @hub/shared/targets, apps/api/src/targets/).

  A target's progress is worked out from the company's VERIFIED entries when
  it's read, never stored. Only the base year's figures are copied (base_kg,
  base_metric_value) when the target is set: a correction in the base year
  then shows as "the base year's figures changed" and people update the base
  with a reason, instead of the target moving silently.
*/

/** Milestones on the way to the target year (validated by the API) */
export type TargetMilestone = { year: number; reductionPercent: number }

/*
  Business metrics: what an intensity target divides the emissions by
  (revenue in MYR million, tonnes produced, floor area...), with one value per
  calendar year typed in by people.
*/
export const businessMetrics = pgTable(
  'business_metrics',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    unit: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [uniqueIndex('business_metrics_company_name_unique').on(table.organizationId, sql`lower(${table.name})`)],
)

export const businessMetricValues = pgTable(
  'business_metric_values',
  {
    metricId: uuid()
      .notNull()
      .references(() => businessMetrics.id, { onDelete: 'cascade' }),
    /** Also here, so every query can be limited to the company */
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    year: smallint().notNull(),
    value: numeric({ mode: 'number' }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    primaryKey({ columns: [table.metricId, table.year] }),
    check('business_metric_values_value_check', sql`${table.value} > 0`),
    check('business_metric_values_year_check', sql`${table.year} between 1990 and 2100`),
    index('business_metric_values_company_idx').on(table.organizationId),
  ],
)

export const reductionTargets = pgTable(
  'reduction_targets',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    /** Which scopes it covers: {1,2}, {1,2,3}... (unique, in order) */
    scopes: smallint().array().notNull(),
    /** absolute | intensity */
    kind: text().notNull(),
    /**
     * An intensity target's business metric. A metric in use can't be deleted
     * ('no action', not 'restrict': deleting a whole company removes both in one
     * statement, and only 'no action' waits until the end of it to check).
     */
    metricId: uuid().references(() => businessMetrics.id, { onDelete: 'no action' }),
    baseYear: smallint().notNull(),
    targetYear: smallint().notNull(),
    /** % lower than the base year in the target year */
    reductionPercent: numeric({ precision: 5, scale: 2, mode: 'number' }).notNull(),
    /** sbti_15 | sme_climate_hub | net_zero | custom (only kept while the target meets it) */
    preset: text().notNull().default('custom'),
    milestones: jsonb().$type<TargetMilestone[]>().notNull().default([]),
    notes: text(),
    /**
     * Business-as-usual growth in % a year, typed in by people for the target's
     * plan (null = none entered: emissions are taken to stay at the base year)
     */
    bauGrowthPercent: numeric({ precision: 5, scale: 2, mode: 'number' }),
    /** The base year's verified emissions of these scopes when the base was set (kg CO2e) */
    baseKg: numeric({ mode: 'number' }).notNull(),
    /** An intensity target's metric value of the base year, when the base was set */
    baseMetricValue: numeric({ mode: 'number' }),
    baseSetAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    baseSetBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Goes up with every change: a change based on an older version is refused */
    version: integer().notNull().default(1),
    archivedAt: timestamp({ withTimezone: true }),
    archivedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    check('reduction_targets_kind_check', sql`${table.kind} in ('absolute', 'intensity')`),
    check(
      'reduction_targets_metric_check',
      sql`(${table.kind} = 'absolute' and ${table.metricId} is null and ${table.baseMetricValue} is null) or (${table.kind} = 'intensity' and ${table.metricId} is not null and ${table.baseMetricValue} > 0)`,
    ),
    check('reduction_targets_preset_check', sql`${table.preset} in ('sbti_15', 'sme_climate_hub', 'net_zero', 'custom')`),
    check('reduction_targets_years_check', sql`${table.baseYear} >= 1990 and ${table.targetYear} > ${table.baseYear} and ${table.targetYear} <= 2100`),
    check('reduction_targets_percent_check', sql`${table.reductionPercent} > 0 and ${table.reductionPercent} <= 100`),
    check('reduction_targets_scopes_check', sql`cardinality(${table.scopes}) between 1 and 3 and ${table.scopes} <@ array[1, 2, 3]::smallint[]`),
    check('reduction_targets_base_check', sql`${table.baseKg} > 0`),
    check('reduction_targets_growth_check', sql`${table.bauGrowthPercent} between -50 and 100`),
    index('reduction_targets_company_idx').on(table.organizationId, table.createdAt),
    index('reduction_targets_metric_idx').on(table.metricId),
  ],
)

/*
  Who did what to which target (created, changed with a reason, base year
  updated, archived, restored, deleted) and to the business metrics. Kept when
  a target is deleted: `target_id` becomes null and `details` still names it.
  IFRS S2 asks companies to explain changes to their targets: this is where
  the reasons are.
*/
export const reductionTargetEvents = pgTable(
  'reduction_target_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    targetId: uuid().references(() => reductionTargets.id, { onDelete: 'set null' }),
    /** created | updated | rebased | plan | archived | restored | deleted | metric_created | metric_updated | metric_deleted | metric_values */
    action: text().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('reduction_target_events_company_idx').on(table.organizationId, table.createdAt.desc(), table.id.desc()),
    index('reduction_target_events_target_idx').on(table.targetId, table.createdAt.desc(), table.id.desc()),
  ],
)
