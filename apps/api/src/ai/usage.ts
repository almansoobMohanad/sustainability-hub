import { and, eq, sql, type Database } from '@hub/db'
import { aiGrants, aiKeys, aiPlatform, aiSettings, aiUsage } from '@hub/db/schema'
import { isAiProvider } from '@hub/shared/ai'
import { isOffered, type AiConfig } from './config'
import { MAX_INPUT_BYTES, costOf, findModel, highestCost, inputBytes, type AiModel } from './models'
import type { AiConnection, AiError, AiRequest, TokenUsage } from './types'

/*
  Spending limits that hold even when requests arrive at the same moment.

  1. beginUsage: in one short transaction, under a lock, decide which connection
     to use, add up the month and RESERVE the most the request can cost. If
     that doesn't fit, nothing is sent.
  2. The provider is called, outside any transaction.
  3. finishUsage: replace the reserved amount with the real one.

  Locks (released when the transaction ends), always in this order, so two
  requests can't wait for each other: the platform's (our AI only, its limit
  is shared by all companies), then the company's. Changing a company's AI
  settings takes the company lock too, so a request never uses settings that
  were just changed.

  If the server stops in the middle (step 3 never happens), the row stays
  reserved. After STALE_MINUTES it counts as failed: for the company's
  allowance of our AI nothing, everywhere else the whole reserved amount (it
  may have been charged). That's worked out when adding up, so nothing has to
  clean up. Requests time out long before that.

  Months are calendar months in UTC, for every company and the platform alike.
*/

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Executor = Database | Transaction

export const STALE_MINUTES = 10
/** Per company: requests running at once, and per hour (any result) */
export const MAX_RUNNING = 2
export const MAX_PER_HOUR = 60
/** Per person, whichever company: checking keys must not become a way to try out stolen ones */
export const MAX_KEY_TESTS_PER_HOUR = 10

export const KEY_TEST = 'key_test'

/** Must match the column defaults of ai_platform (used when it has no row) */
const PLATFORM_DEFAULTS = { enabled: true, monthlyLimit: 20_000_000, defaultAllowance: 100_000 }

export const monthStart = sql`date_trunc('month', now(), 'UTC')`
const isStale = sql`${aiUsage.status} = 'reserved' and ${aiUsage.createdAt} < now() - make_interval(mins => ${STALE_MINUTES})`

/** What a row counts towards the company's allowance or limit */
const companyAmount = sql`case
  when ${isStale} and ${aiUsage.connection} = 'hub' then 0
  when ${aiUsage.status} = 'reserved' then ${aiUsage.reserved}
  else ${aiUsage.charged} end`

/** What a row counts towards the platform's limit: what we (probably) pay */
const platformAmount = sql`case when ${aiUsage.status} = 'reserved' then ${aiUsage.reserved} else ${aiUsage.cost} end`

const lock = (tx: Transaction, name: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub:ai:${name}`}, 0))`)

/** Held until the transaction ends: one change to a company's AI settings or reservations at a time */
export const lockCompanyAi = (tx: Transaction, companyId: string) => lock(tx, `company:${companyId}`)

/** This month so far, in micro-dollars, running requests included */
export async function companyMonth(db: Executor, companyId: string) {
  const [row] = await db
    .select({
      hub: sql<number>`coalesce(sum(${companyAmount}) filter (where ${aiUsage.connection} = 'hub'), 0)`.mapWith(Number),
      own: sql<number>`coalesce(sum(${companyAmount}) filter (where ${aiUsage.connection} = 'own'), 0)`.mapWith(Number),
    })
    .from(aiUsage)
    .where(and(eq(aiUsage.organizationId, companyId), sql`${aiUsage.createdAt} >= ${monthStart}`))
  return row
}

/** Our AI for everyone: on or off, the limit, the default allowance, and what this month has (probably) cost us */
export async function platformMonth(db: Executor) {
  const [settings] = await db
    .select({
      enabled: aiPlatform.enabled,
      monthlyLimit: aiPlatform.monthlyLimit,
      defaultAllowance: aiPlatform.defaultAllowance,
    })
    .from(aiPlatform)
  const [month] = await db
    .select({ spent: sql<number>`coalesce(sum(${platformAmount}), 0)`.mapWith(Number) })
    .from(aiUsage)
    .where(and(eq(aiUsage.connection, 'hub'), sql`${aiUsage.createdAt} >= ${monthStart}`))
  return { ...(settings ?? PLATFORM_DEFAULTS), spent: month.spent }
}

/** Why a request wasn't sent. Nothing was spent. */
export type AiRefusal =
  | 'off'
  | 'hub_unavailable'
  | 'hub_paused'
  | 'no_allowance'
  | 'allowance_used'
  | 'own_limit_reached'
  | 'key_missing'
  | 'key_unreadable'
  | 'model_not_offered'
  | 'too_long'
  | 'already_running'
  | 'too_many_running'
  | 'too_many_requests'
  | 'too_many_key_tests'

export type ConnectionKind = 'hub' | 'own'

export type Begun = { ok: true; usageId: string; kind: ConnectionKind; model: AiModel; connection: AiConnection; reserved: number }

type BeginInput = {
  companyId: string
  userId: string
  /** What it's for; stored with the usage */
  feature: string
  /** Only one request of this company for this feature at a time */
  exclusive?: boolean
  request: AiRequest
  /**
   * Checking a key that isn't saved yet: use this one instead of the company's
   * connection. It counts towards the company's own-key month, but that limit
   * doesn't stop it (otherwise a full month would block replacing a key).
   */
  candidate?: AiConnection
}

type Chosen = { kind: ConnectionKind; model: AiModel; connection: AiConnection; limit: number | null }

/** Which connection the company uses right now (settings, its key and its allowance in one query) */
async function chooseConnection(
  tx: Transaction,
  ai: AiConfig,
  companyId: string,
): Promise<Chosen | { refused: AiRefusal }> {
  const { rows } = await tx.execute<{
    mode: string
    own_model: string | null
    own_limit: string | null
    provider: string | null
    encrypted_key: string | null
    allowance: string | null
  }>(sql`
    select s.mode, s.own_model, s.own_monthly_limit as own_limit, k.provider, k.encrypted_key,
           -- A company we set an allowance for (0 included) keeps it; others get the default
           coalesce(g.monthly_allowance,
                    (select p.default_allowance from ${aiPlatform} p),
                    ${PLATFORM_DEFAULTS.defaultAllowance}) as allowance
      from ${aiSettings} s
      left join ${aiKeys} k on k.organization_id = s.organization_id
      left join ${aiGrants} g on g.organization_id = s.organization_id
     where s.organization_id = ${companyId}`)
  const row = rows[0]

  if (row?.mode === 'hub') {
    if (!ai.hub) return { refused: 'hub_unavailable' }
    const allowance = Number(row.allowance ?? 0)
    if (allowance === 0) return { refused: 'no_allowance' }
    const { model, apiKey } = ai.hub
    return { kind: 'hub', model, connection: { provider: model.provider, model: model.id, apiKey }, limit: allowance }
  }

  if (row?.mode === 'own') {
    const { provider, encrypted_key: stored } = row
    if (!stored || !isAiProvider(provider)) return { refused: 'key_missing' }
    const model = findModel(provider, row.own_model ?? '')
    if (!model || !isOffered(ai, model)) return { refused: 'model_not_offered' }
    const apiKey = ai.vault?.decrypt(stored, { companyId, provider }) ?? null
    if (apiKey === null) return { refused: 'key_unreadable' }
    const limit = row.own_limit === null ? null : Number(row.own_limit)
    return { kind: 'own', model, connection: { provider, model: model.id, apiKey }, limit }
  }

  return { refused: 'off' }
}

export async function beginUsage(
  db: Database,
  ai: AiConfig,
  { companyId, userId, feature, exclusive = false, request, candidate }: BeginInput,
): Promise<Begun | { ok: false; reason: AiRefusal }> {
  const refuse = (reason: AiRefusal) => ({ ok: false as const, reason })
  if (inputBytes(request) > MAX_INPUT_BYTES) return refuse('too_long')

  return db.transaction(async (tx) => {
    // Before knowing which connection it is (that needs the company lock, which
    // comes second): only companies on our AI need the platform's lock, so look
    // first and check again below.
    const [before] = candidate
      ? []
      : await tx.select({ mode: aiSettings.mode }).from(aiSettings).where(eq(aiSettings.organizationId, companyId))
    const platformLocked = before?.mode === 'hub'
    if (platformLocked) await lock(tx, 'platform')
    await lockCompanyAi(tx, companyId)

    let chosen: Chosen | { refused: AiRefusal }
    if (candidate) {
      const model = findModel(candidate.provider, candidate.model)
      chosen =
        model && isOffered(ai, model)
          ? { kind: 'own', model, connection: candidate, limit: null }
          : { refused: 'model_not_offered' }
    } else {
      chosen = await chooseConnection(tx, ai, companyId)
    }
    if ('refused' in chosen) return refuse(chosen.refused)
    const { kind, model, connection, limit } = chosen
    // Switched to our AI between the two looks: without the platform's lock its limit can't be checked
    if (kind === 'hub' && !platformLocked) return refuse('too_many_running')

    const [recent] = await tx
      .select({
        running: sql<number>`(count(*) filter (where ${aiUsage.status} = 'reserved' and not (${isStale})))::int`,
        sameFeature: sql<number>`(count(*) filter (where ${aiUsage.feature} = ${feature}
          and ${aiUsage.status} = 'reserved' and not (${isStale})))::int`,
        total: sql<number>`count(*)::int`,
      })
      .from(aiUsage)
      .where(and(eq(aiUsage.organizationId, companyId), sql`${aiUsage.createdAt} > now() - interval '1 hour'`))
    if (exclusive && recent.sameFeature > 0) return refuse('already_running')
    if (recent.running >= MAX_RUNNING) return refuse('too_many_running')
    if (recent.total >= MAX_PER_HOUR) return refuse('too_many_requests')

    if (feature === KEY_TEST) {
      const [tests] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(aiUsage)
        .where(
          and(
            eq(aiUsage.userId, userId),
            eq(aiUsage.feature, KEY_TEST),
            sql`${aiUsage.createdAt} > now() - interval '1 hour'`,
          ),
        )
      if (tests.total >= MAX_KEY_TESTS_PER_HOUR) return refuse('too_many_key_tests')
    }

    const reserved = highestCost(model, request)
    if (limit !== null) {
      const month = await companyMonth(tx, companyId)
      if (month[kind] + reserved > limit) return refuse(kind === 'hub' ? 'allowance_used' : 'own_limit_reached')
    }
    if (kind === 'hub') {
      const platform = await platformMonth(tx)
      if (!platform.enabled || platform.spent + reserved > platform.monthlyLimit) return refuse('hub_paused')
    }

    const [{ id }] = await tx
      .insert(aiUsage)
      .values({
        organizationId: companyId,
        userId,
        connection: kind,
        provider: model.provider,
        model: model.id,
        feature,
        reserved,
      })
      .returning({ id: aiUsage.id })
    return { ok: true, usageId: id, kind, model, connection, reserved }
  })
}

/** Replaces the reserved amount with what it really cost (once: a second call changes nothing) */
export async function finishUsage(
  db: Database,
  { usageId, kind, model, reserved }: Begun,
  result: { usage: TokenUsage } | { error: AiError },
) {
  const error = 'error' in result ? result.error : null
  const spent = 'error' in result ? result.error.spent : result.usage
  const tokens = typeof spent === 'string' ? null : spent
  const cost = tokens ? costOf(model, tokens) : spent === 'unknown' ? reserved : 0

  await db
    .update(aiUsage)
    .set({
      status: error ? 'failed' : 'done',
      cost,
      // When our AI fails, the company doesn't pay for it; with its own key the provider may charge it
      charged: error && kind === 'hub' ? 0 : cost,
      inputTokens: tokens?.inputTokens ?? null,
      outputTokens: tokens?.outputTokens ?? null,
      // e.g. "overloaded:503": our code and the provider's HTTP status, to find out later what went wrong
      error: error ? error.code + (error.status === null ? '' : `:${error.status}`) : null,
      finishedAt: sql`now()`,
    })
    .where(and(eq(aiUsage.id, usageId), eq(aiUsage.status, 'reserved')))
}
