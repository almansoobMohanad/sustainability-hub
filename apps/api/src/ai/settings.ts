import { eq, sql, type Database } from '@hub/db'
import { aiEvents, aiGrants, aiKeys, aiSettings, users } from '@hub/db/schema'
import {
  AI_AGREEMENT_VERSION,
  AI_LIMITS,
  AI_MODES,
  isOwnKeyProvider,
  type AiMode,
  type OwnKeyProvider,
} from '@hub/shared/ai'
import { isOffered, type AiConfig } from './config'
import { AI_MODELS, findModel } from './models'
import type { AiConnection } from './types'
import { companyMonth, lockCompanyAi, platformMonth } from './usage'

/*
  A company's AI settings: off, our AI, or its own key. Every change is made
  under the company's lock (usage.ts) and recorded in ai_events. The key itself
  only ever leaves this file to be used for a request: nothing returns it.
*/

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const MICRO = 1_000_000
const toUsd = (micro: number) => micro / MICRO
const toMicro = (usd: number) => Math.round(usd * MICRO)

/** A request the rules don't allow; nothing was changed */
export type Refused = { refused: { status: 400 | 409; code: string; message: string } }
const refuse = (status: 400 | 409, code: string, message: string): Refused => ({ refused: { status, code, message } })

const ownKeysOff = refuse(409, 'own_keys_unavailable', "Own API keys aren't available here.")
const unknownModel = refuse(400, 'model_not_offered', "This model isn't available for this provider.")

const isMode = (value: string | undefined): value is AiMode => (AI_MODES as readonly (string | undefined)[]).includes(value)

/** The models people can choose for their own key */
export function ownModels(ai: AiConfig) {
  return AI_MODELS.flatMap((model) =>
    isOwnKeyProvider(model.provider) && isOffered(ai, model)
      ? [{ provider: model.provider, id: model.id, label: model.label, tested: model.tested !== null }]
      : [],
  )
}

/** @param keyDetails which key it is and who added it: only for people who manage AI */
export async function readAiSettings(
  db: Database,
  ai: AiConfig,
  companyId: string,
  { keyDetails }: { keyDetails: boolean },
) {
  const [[settings], [key], [grant], month, platform] = await Promise.all([
    db.select().from(aiSettings).where(eq(aiSettings.organizationId, companyId)),
    db
      .select({
        provider: aiKeys.provider,
        lastFour: aiKeys.lastFour,
        createdAt: aiKeys.createdAt,
        addedBy: users.name,
      })
      .from(aiKeys)
      .leftJoin(users, eq(users.id, aiKeys.createdBy))
      .where(eq(aiKeys.organizationId, companyId)),
    db.select({ allowance: aiGrants.monthlyAllowance }).from(aiGrants).where(eq(aiGrants.organizationId, companyId)),
    companyMonth(db, companyId),
    ai.hub ? platformMonth(db) : null,
  ])

  const now = new Date()
  const ownLimit = settings?.ownMonthlyLimit ?? null
  return {
    mode: isMode(settings?.mode) ? settings.mode : ('off' as const),
    /** Our AI; null when this server doesn't have it */
    hub: ai.hub
      ? {
          provider: ai.hub.model.provider,
          modelLabel: ai.hub.model.label,
          // Turned off, or this month's budget for everyone is used up
          paused: !platform || !platform.enabled || platform.spent >= platform.monthlyLimit,
          // Ours for this company, else the default for everyone
          allowanceUsd: toUsd(grant?.allowance ?? platform?.defaultAllowance ?? 0),
          usedUsd: toUsd(month.hub),
        }
      : null,
    /** Own keys; null when this server can't store them */
    own: ai.vault
      ? {
          models: ownModels(ai),
          model: settings?.ownModel ?? null,
          monthlyLimitUsd: ownLimit === null ? null : toUsd(ownLimit),
          usedUsd: toUsd(month.own),
          key:
            key && isOwnKeyProvider(key.provider)
              ? {
                  provider: key.provider,
                  details: keyDetails
                    ? { lastFour: key.lastFour, addedAt: key.createdAt.toISOString(), addedBy: key.addedBy }
                    : null,
                }
              : null,
        }
      : null,
    /** When the month's numbers start again (UTC) */
    resetsAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
  }
}

export type AiSettingsView = Awaited<ReturnType<typeof readAiSettings>>

/** Who gets the data when someone uses AI now; null: it's off, or can't be used on this server */
export async function activeProvider(db: Database, ai: AiConfig, companyId: string) {
  const [row] = await db
    .select({ mode: aiSettings.mode, model: aiSettings.ownModel, provider: aiKeys.provider })
    .from(aiSettings)
    .leftJoin(aiKeys, eq(aiKeys.organizationId, aiSettings.organizationId))
    .where(eq(aiSettings.organizationId, companyId))
  if (row?.mode === 'hub') return ai.hub?.model.provider ?? null
  if (row?.mode !== 'own' || !ai.vault) return null
  const model = findModel(row.provider ?? '', row.model ?? '')
  return model && isOffered(ai, model) ? model.provider : null
}

type Event = { action: string; details: Record<string, unknown> }

async function saveSettings(
  tx: Transaction,
  { companyId, actorId }: { companyId: string; actorId: string },
  changes: Partial<Pick<typeof aiSettings.$inferInsert, 'mode' | 'ownModel' | 'ownMonthlyLimit'>>,
  events: Event[],
) {
  if (Object.keys(changes).length > 0) {
    const set = { ...changes, updatedAt: sql`now()`, updatedBy: actorId }
    await tx
      .insert(aiSettings)
      .values({ organizationId: companyId, ...changes, updatedBy: actorId })
      .onConflictDoUpdate({ target: aiSettings.organizationId, set })
  }
  if (events.length > 0) {
    await tx.insert(aiEvents).values(events.map((event) => ({ organizationId: companyId, actorId, ...event })))
  }
}

async function current(tx: Transaction, companyId: string) {
  const [[settings], [key]] = [
    await tx.select().from(aiSettings).where(eq(aiSettings.organizationId, companyId)),
    await tx.select({ provider: aiKeys.provider }).from(aiKeys).where(eq(aiKeys.organizationId, companyId)),
  ]
  return {
    mode: isMode(settings?.mode) ? settings.mode : ('off' as const),
    ownModel: settings?.ownModel ?? null,
    ownMonthlyLimit: settings?.ownMonthlyLimit ?? null,
    keyProvider: key?.provider ?? null,
  }
}

export type AiSettingsChanges = {
  mode?: AiMode
  /** Needed to turn AI on, or to switch who gets the data: the person saw what is sent, and to whom */
  agreed?: boolean
  model?: string
  monthlyLimitUsd?: number | null
}

export async function updateAiSettings(
  db: Database,
  ai: AiConfig,
  { companyId, actorId, changes }: { companyId: string; actorId: string; changes: AiSettingsChanges },
): Promise<{ saved: true } | Refused> {
  return db.transaction(async (tx) => {
    await lockCompanyAi(tx, companyId)
    const before = await current(tx, companyId)
    const set: Parameters<typeof saveSettings>[2] = {}
    const events: Event[] = []

    const ownModel = changes.model ?? before.ownModel
    if (changes.model !== undefined && changes.model !== before.ownModel) {
      const model = findModel(before.keyProvider ?? '', changes.model)
      if (!model || !isOffered(ai, model)) return unknownModel
      set.ownModel = model.id
      events.push({ action: 'model_changed', details: { from: before.ownModel, to: model.id } })
    }

    if (changes.monthlyLimitUsd !== undefined) {
      const limit = changes.monthlyLimitUsd === null ? null : toMicro(changes.monthlyLimitUsd)
      if (limit !== before.ownMonthlyLimit) {
        set.ownMonthlyLimit = limit
        const from = before.ownMonthlyLimit === null ? null : toUsd(before.ownMonthlyLimit)
        events.push({ action: 'limit_changed', details: { from, to: changes.monthlyLimitUsd } })
      }
    }

    if (changes.mode !== undefined && changes.mode !== before.mode) {
      let provider: string | null = null
      if (changes.mode === 'hub') {
        if (!ai.hub) return refuse(409, 'ai_unavailable', "Our AI isn't available right now.")
        provider = ai.hub.model.provider
      }
      if (changes.mode === 'own') {
        if (!ai.vault) return ownKeysOff
        if (!before.keyProvider) return refuse(409, 'ai_key_missing', 'Add an API key first.')
        const model = findModel(before.keyProvider, ownModel ?? '')
        if (!model || !isOffered(ai, model)) return unknownModel
        provider = before.keyProvider
      }
      if (changes.mode !== 'off' && changes.agreed !== true) {
        return refuse(400, 'agreement_needed', 'Confirm what is sent to the AI provider first.')
      }
      set.mode = changes.mode
      events.push({
        action: 'mode_changed',
        details: {
          from: before.mode,
          to: changes.mode,
          ...(changes.mode === 'off' ? {} : { provider, agreement: AI_AGREEMENT_VERSION }),
        },
      })
    }

    await saveSettings(tx, { companyId, actorId }, set, events)
    return { saved: true as const }
  })
}

/** Whether a key could be saved; checked before testing it, so a hopeless one is never sent anywhere */
export function checkNewKey(ai: AiConfig, { provider, model }: { provider: OwnKeyProvider; model: string }): Refused | null {
  if (!ai.vault) return ownKeysOff
  const found = findModel(provider, model)
  return found && isOffered(ai, found) ? null : unknownModel
}

/** Saves a tested key (replacing any other) and starts using it. The person agreed to what is sent, and to whom. */
export async function saveOwnKey(
  db: Database,
  ai: AiConfig,
  {
    companyId,
    actorId,
    provider,
    model,
    apiKey,
  }: { companyId: string; actorId: string; provider: OwnKeyProvider; model: string; apiKey: string },
): Promise<{ saved: true } | Refused> {
  const { vault } = ai
  if (!vault) return ownKeysOff
  const encryptedKey = vault.encrypt(apiKey, { companyId, provider })

  return db.transaction(async (tx) => {
    await lockCompanyAi(tx, companyId)
    const before = await current(tx, companyId)
    const key = { provider, encryptedKey, lastFour: apiKey.slice(-4), createdBy: actorId }
    await tx
      .insert(aiKeys)
      .values({ organizationId: companyId, ...key })
      .onConflictDoUpdate({ target: aiKeys.organizationId, set: { ...key, createdAt: sql`now()` } })

    const replaced = before.keyProvider !== null
    await saveSettings(
      tx,
      { companyId, actorId },
      {
        mode: 'own',
        ownModel: model,
        // A first key starts with a limit; replacing one keeps what people chose (also "no limit")
        ...(replaced ? {} : { ownMonthlyLimit: toMicro(AI_LIMITS.defaultMonthlyUsd) }),
      },
      [
        {
          action: replaced ? 'key_replaced' : 'key_added',
          details: {
            provider,
            model,
            ...(replaced ? { previousProvider: before.keyProvider } : {}),
            previousMode: before.mode,
            agreement: AI_AGREEMENT_VERSION,
          },
        },
      ],
    )
    return { saved: true as const }
  })
}

/** Deletes the key. If it was in use, AI is off afterwards (it never switches to our AI by itself). */
export async function removeOwnKey(db: Database, { companyId, actorId }: { companyId: string; actorId: string }) {
  await db.transaction(async (tx) => {
    await lockCompanyAi(tx, companyId)
    const before = await current(tx, companyId)
    if (!before.keyProvider) return
    await tx.delete(aiKeys).where(eq(aiKeys.organizationId, companyId))
    await saveSettings(
      tx,
      { companyId, actorId },
      { ownModel: null, ...(before.mode === 'own' ? { mode: 'off' } : {}) },
      [{ action: 'key_removed', details: { provider: before.keyProvider, previousMode: before.mode } }],
    )
  })
}

/** The saved key, opened, to test it again: for testConnection only */
export async function savedConnection(
  db: Database,
  ai: AiConfig,
  companyId: string,
): Promise<AiConnection | Refused> {
  const [row] = await db
    .select({ provider: aiKeys.provider, encryptedKey: aiKeys.encryptedKey, model: aiSettings.ownModel })
    .from(aiKeys)
    .leftJoin(aiSettings, eq(aiSettings.organizationId, aiKeys.organizationId))
    .where(eq(aiKeys.organizationId, companyId))
  if (!ai.vault) return ownKeysOff
  if (!row || !isOwnKeyProvider(row.provider)) return refuse(409, 'ai_key_missing', 'There is no saved API key.')
  if (!row.model) return unknownModel
  const apiKey = ai.vault.decrypt(row.encryptedKey, { companyId, provider: row.provider })
  if (apiKey === null) {
    return refuse(409, 'ai_key_unreadable', "The saved API key can't be opened any more. Add it again.")
  }
  return { provider: row.provider, model: row.model, apiKey }
}
