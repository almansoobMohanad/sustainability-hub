import { sql, type SQL } from 'drizzle-orm'
import {
  boolean,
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
  Emission factor library.

    factor_libraries   a published family of factors: "uk-ghg" (UK Government GHG
                       Conversion Factors), "my-grid" (Malaysian grid
                       electricity); publisher + licence live here
    factor_sets        one year of a library (UK 2019 ... UK 2026)
    emission_sources   WHAT is measured ("Diesel (average biofuel blend)"), the same
                       row across all years, so a company's choices and sector
                       templates never have to be redone when a new year arrives
    emission_factors   the value: source x unit x year -> kg CO2e per unit

  A company can add to it, for itself only:
    emission_sources   with organization_id set (and no library): its own source
    company_factors    its own values, for its own sources or instead of a
                       built-in factor
  Own sources share the table so entries and company_sources work the same for
  both. Every query must therefore say which sources it may see: the built-in
  ones (library_code is not null) and/or one company's (organization_id = ...).

  Loaded automatically on API startup from packages/db/seed (see
  factor-library.ts); nobody runs an import by hand. Entries (next branch) will
  store the factor value they were calculated with, so loading a corrected file
  never changes past totals.
*/

export const factorLibraries = pgTable('factor_libraries', {
  /** Stable code, e.g. "uk-ghg" */
  code: text().primaryKey(),
  title: text().notNull(),
  publisher: text().notNull(),
  licence: text().notNull(),
  licenceUrl: text().notNull(),
  /** Hash of the loaded sources file (+ storage format); when it changes, sources are reloaded */
  sourcesSha256: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
})

export const factorSets = pgTable(
  'factor_sets',
  {
    id: uuid().primaryKey().defaultRandom(),
    libraryCode: text()
      .notNull()
      .references(() => factorLibraries.code),
    year: smallint().notNull(),
    /** The publisher's version label, e.g. "v1.1" or "revised" */
    version: text().notNull(),
    sourceUrl: text().notNull(),
    /** Hash of the loaded data; when the seed file changes, this year is reloaded */
    contentSha256: text().notNull(),
    factorCount: integer().notNull(),
    loadedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('factor_sets_library_year_unique').on(table.libraryCode, table.year)],
)

export const emissionSources = pgTable(
  'emission_sources',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Built-in sources: their library. Null for a company's own source */
    libraryCode: text().references(() => factorLibraries.code),
    /** A company's own source: that company (only it can see the source). Null for built-in sources */
    organizationId: uuid().references(() => organizations.id, { onDelete: 'cascade' }),
    /**
     * Stable identity inside the library, e.g. "1 > fuels > liquid fuels > diesel
     * (average biofuel blend)"; for own sources just a unique text
     */
    key: text().notNull(),
    scope: smallint().notNull(),
    /** Top level, e.g. "Fuels", "Business travel- air" */
    category: text().notNull(),
    /** The levels below the category, e.g. ["Liquid fuels", "Diesel (average biofuel blend)"] */
    path: text().array().notNull(),
    /** For display and search, e.g. "Liquid fuels · Diesel (average biofuel blend)", "Hotel stay · Malaysia" */
    name: text().notNull(),
    /** The publisher's own order (fuels, then vehicles, ...), for lists */
    sortOrder: integer().notNull(),
    /** Lower-case category + name, kept up to date by Postgres; what search matches against */
    searchText: text()
      .notNull()
      .generatedAlwaysAs((): SQL => sql`lower(category || ' ' || name)`),
  },
  (table) => [
    uniqueIndex('emission_sources_library_key_unique').on(table.libraryCode, table.key),
    /*
      Indexes for the library search (GET /api/v1/emission-sources):
      - lists are ordered and paged by (scope, sort_order) within a library,
        optionally filtered by category: these two serve both cases
      - search ("contains these words", e.g. "diesel van") uses a trigram index:
        a normal b-tree can't answer LIKE '%word%', pg_trgm's GIN index can
    */
    index('emission_sources_library_scope_order_idx').on(table.libraryCode, table.scope, table.sortOrder),
    index('emission_sources_library_category_order_idx').on(
      table.libraryCode,
      table.category,
      table.scope,
      table.sortOrder,
    ),
    index('emission_sources_search_trgm_idx').using('gin', table.searchText.op('gin_trgm_ops')),
    // The list of ALL built-in libraries together (positions repeat between libraries, so the id decides ties)
    index('emission_sources_builtin_order_idx')
      .on(table.scope, table.sortOrder, table.id)
      .where(sql`${table.libraryCode} is not null`),
    // A company's own sources, and no two with the same "Category · Name" (what imports match on)
    uniqueIndex('emission_sources_own_label_unique')
      .on(table.organizationId, sql`lower(${table.category})`, sql`lower(${table.name})`)
      .where(sql`${table.organizationId} is not null`),
    check('emission_sources_owner_check', sql`num_nonnulls(${table.libraryCode}, ${table.organizationId}) = 1`),
    check('emission_sources_scope_check', sql`${table.scope} between 1 and 3`),
  ],
)

export const emissionFactors = pgTable(
  'emission_factors',
  {
    id: uuid().primaryKey().defaultRandom(),
    factorSetId: uuid()
      .notNull()
      .references(() => factorSets.id),
    sourceId: uuid()
      .notNull()
      .references(() => emissionSources.id),
    /** e.g. "litres", "kWh (Gross CV)", "passenger.km" */
    unit: text().notNull(),
    kgCo2ePerUnit: numeric({ mode: 'number' }).notNull(),
  },
  (table) => [
    // Also serves "the factor for this source + unit, by year" lookups
    uniqueIndex('emission_factors_source_unit_set_unique').on(table.sourceId, table.unit, table.factorSetId),
    index('emission_factors_set_idx').on(table.factorSetId),
  ],
)

/*
  Per-company settings that aren't part of Better Auth's organizations table
  (kept separate so that generated table stays untouched).
*/
export const companySettings = pgTable('company_settings', {
  organizationId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  /** One of SECTORS in @hub/shared/sectors; null until chosen */
  sector: text(),
  /** New entries start Pending and need a Manager/Admin to verify them (false: verified automatically) */
  requireVerification: boolean().notNull().default(true),
  /** The year reductions are measured against (reports, later the dashboard and roadmap); null until chosen */
  baselineYear: smallint(),
  /** One of ELECTRICITY_REGIONS in @hub/shared/factors; null until chosen */
  electricityRegion: text(),
  /** The month the financial year ends in (1-12; 12 = the calendar year); null until chosen. Reports keep their own dates. */
  financialYearEndMonth: smallint(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  check('company_settings_baseline_year_check', sql`${table.baselineYear} between 1990 and 2100`),
  check('company_settings_financial_year_end_month_check', sql`${table.financialYearEndMonth} between 1 and 12`),
  check(
    'company_settings_electricity_region_check',
    sql`${table.electricityRegion} in ('peninsular', 'sabah', 'sarawak', 'uk', 'other')`,
  ),
])

/*
  The emission sources a company tracks: what the Add emissions picker offers.
  Filled from a sector template when the company is created, then edited on the
  Emission sources page.
*/
export const companySources = pgTable(
  'company_sources',
  {
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    sourceId: uuid()
      .notNull()
      .references(() => emissionSources.id),
    /** Unit offered first when entering data (e.g. litres for diesel); null = the first available */
    defaultUnit: text(),
    addedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    addedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.sourceId] })],
)

/*
  A company's own factor values: for its own sources, or instead of a built-in
  factor. A value applies from its year on, until a newer own value; before it,
  a built-in source keeps its built-in factor (factors/factor-values.ts in the
  API). Entries store the value they used, so changing one here never changes
  past entries.
*/
export const companyFactors = pgTable(
  'company_factors',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    sourceId: uuid()
      .notNull()
      .references(() => emissionSources.id, { onDelete: 'cascade' }),
    unit: text().notNull(),
    year: smallint().notNull(),
    kgCo2ePerUnit: numeric({ mode: 'number' }).notNull(),
    /** Where the value comes from, e.g. "Supplier certificate 2025" (required: reports need evidence) */
    reference: text().notNull(),
    notes: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    // Also serves the lookup (company + sources) and one source's list
    uniqueIndex('company_factors_source_unit_year_unique').on(
      table.organizationId,
      table.sourceId,
      table.unit,
      table.year,
    ),
    check('company_factors_value_check', sql`${table.kgCo2ePerUnit} >= 0`),
    check('company_factors_year_check', sql`${table.year} between 1990 and 2100`),
  ],
)

/*
  History of a company's own sources and values: who changed what, and when.
  Kept when the source is deleted (source_id becomes null; `details` has its name).
*/
export const companyFactorEvents = pgTable(
  'company_factor_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    sourceId: uuid().references(() => emissionSources.id, { onDelete: 'set null' }),
    /** source_added | source_renamed | source_deleted | factor_added | factor_changed | factor_removed */
    action: text().notNull(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** e.g. { unit, year, from: {...}, to: {...} }, or { from: "Old name", to: "New name" } */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One source's history, newest first (keyset pages)
    index('company_factor_events_source_idx').on(
      table.organizationId,
      table.sourceId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
  ],
)
