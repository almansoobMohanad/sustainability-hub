import { sql } from 'drizzle-orm'
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { organizations, users } from './auth'

/*
  AI drafting: which connection a company uses, its own key (encrypted), the
  allowance we give it, and what every request cost.

  Money is in millionths of a US dollar ("micro-dollars", whole numbers), so
  adding up thousands of tiny amounts never rounds. 1 US dollar = 1,000,000.
*/

const microUsd = () => bigint({ mode: 'number' })

/** No row = off */
export const aiSettings = pgTable(
  'ai_settings',
  {
    organizationId: uuid()
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** off | hub (our AI) | own (the company's key); see AI_MODES in @hub/shared/ai */
    mode: text().notNull().default('off'),
    /** The model used with the company's own key (it belongs to the key's provider) */
    ownModel: text(),
    /** The company's own monthly limit for its own key; null = no limit */
    ownMonthlyLimit: microUsd(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    check('ai_settings_mode_check', sql`${table.mode} in ('off', 'hub', 'own')`),
    check('ai_settings_own_limit_check', sql`${table.ownMonthlyLimit} > 0`),
  ],
)

/*
  The company's own API key, at most one. Only the encrypted form is stored
  (apps/api/src/ai/key-vault.ts); the secret that opens it is never in the
  database. The last four characters let people recognise which key it is.
*/
export const aiKeys = pgTable('ai_keys', {
  organizationId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  provider: text().notNull(),
  encryptedKey: text().notNull(),
  lastFour: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
})

/*
  How much of OUR AI a company may use each month, set by us per company with
  `pnpm --filter @hub/api ai:admin grant` (0 = none, e.g. to stop abuse). No row
  = ai_platform's default allowance. Anyone can sign up and create companies,
  so that default stays small: the platform's monthly limit caps the total.
*/
export const aiGrants = pgTable(
  'ai_grants',
  {
    organizationId: uuid()
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    monthlyAllowance: microUsd().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('ai_grants_allowance_check', sql`${table.monthlyAllowance} >= 0`)],
)

/*
  Our AI for everyone: the off switch, the most it may cost us in a month, and
  the allowance of companies we haven't set one for. In the database (not the
  environment), so it works at once, without a deploy.
  At most one row (id is always true); no row = the defaults below.
*/
export const aiPlatform = pgTable(
  'ai_platform',
  {
    id: boolean().primaryKey().default(true),
    enabled: boolean().notNull().default(true),
    monthlyLimit: microUsd().notNull().default(20_000_000),
    /** US$0.10 a month: enough to try it (a draft costs well under a cent with GPT-6 Luna) */
    defaultAllowance: microUsd().notNull().default(100_000),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('ai_platform_one_row_check', sql`${table.id}`),
    check('ai_platform_limit_check', sql`${table.monthlyLimit} >= 0`),
    check('ai_platform_default_allowance_check', sql`${table.defaultAllowance} >= 0`),
  ],
)

/*
  One row per AI request. Before calling a provider the most it can cost is
  "reserved" (status reserved), so requests running at the same time can't
  spend the same money twice; afterwards the row gets the real numbers
  (apps/api/src/ai/usage.ts). It never holds what was sent or answered.

  Two amounts, because they can differ:
    cost      what the provider (probably) charged: counts towards the platform's limit
    charged   what counts towards the company's allowance or limit; 0 when our AI failed

  Deleting a company or person keeps the row without them: the money is spent,
  so it still has to count towards the platform's limit.
*/
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid().references(() => organizations.id, { onDelete: 'set null' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** hub | own */
    connection: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    /** What it was for, e.g. key_test */
    feature: text().notNull(),
    /** reserved | done | failed */
    status: text().notNull().default('reserved'),
    reserved: microUsd().notNull(),
    cost: microUsd().notNull().default(0),
    charged: microUsd().notNull().default(0),
    inputTokens: integer(),
    outputTokens: integer(),
    /** failed: the error code (never the provider's text) */
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    check('ai_usage_connection_check', sql`${table.connection} in ('hub', 'own')`),
    check('ai_usage_status_check', sql`${table.status} in ('reserved', 'done', 'failed')`),
    check('ai_usage_amounts_check', sql`${table.reserved} >= 0 and ${table.cost} >= 0 and ${table.charged} >= 0`),
    // A company's month, its running requests and its last hour
    index('ai_usage_company_idx').on(table.organizationId, table.createdAt),
    // The whole platform's month (our AI only)
    index('ai_usage_hub_idx')
      .on(table.createdAt)
      .where(sql`${table.connection} = 'hub'`),
    // One person's key tests in the last hour, across companies
    index('ai_usage_user_idx').on(table.userId, table.createdAt),
  ],
)

/** Who changed the AI settings, and what people agreed to. Never contains a key. */
export const aiEvents = pgTable(
  'ai_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** mode_changed | model_changed | limit_changed | key_added | key_replaced | key_removed */
    action: text().notNull(),
    /** e.g. { from: "off", to: "own", provider: "openai", agreement: 1 } */
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_events_company_idx').on(table.organizationId, table.createdAt.desc())],
)
