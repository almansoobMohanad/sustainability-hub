import { createHash } from 'node:crypto'
import { AI_PROVIDER_NAMES } from '@hub/shared/ai'
import { callAi } from './call'
import { createKeyVault, parseVaultSecret, type KeyVault } from './key-vault'
import { AI_MODELS, findModel, type AiModel } from './models'
import type { CallAi } from './types'

/*
  What AI this server offers, from its environment. Both parts are optional;
  with neither, the app has no AI settings at all and everything else works.
*/

export type AiConfig = {
  call: CallAi
  /** Our AI: our own account at a model host; null = not set up here */
  hub: { model: AiModel; apiKey: string } | null
  /** Opens and locks companies' own keys; null = own keys aren't possible here */
  vault: KeyVault | null
  /** Offer models nobody has compared yet (development) */
  allowUntested: boolean
}

type AiEnv = {
  NODE_ENV: string
  AI_HUB_API_KEY?: string
  /** The host of our own account */
  AI_HUB_PROVIDER: string
  AI_HUB_MODEL: string
  AI_KEYS_SECRET?: string
  AI_KEYS_SECRET_PREVIOUS?: string
  AI_ALLOW_UNTESTED_MODELS: boolean
}

function readSecret(name: string, text: string) {
  const secret = parseVaultSecret(text)
  if (!secret) throw new Error(`${name} must be 32 random bytes as base64 (see apps/api/.env.example)`)
  return secret
}

/**
 * @param localDatabase whether the database is the one on this computer. Only
 * then (and in development) is there a built-in secret for own keys: it's in
 * the source code, so it must never protect keys in a shared database.
 * @throws with a clear message when a setting is wrong
 */
export function createAiConfig(env: AiEnv, { localDatabase }: { localDatabase: boolean }): AiConfig {
  const allowUntested = env.AI_ALLOW_UNTESTED_MODELS
  const isOffered = (model: AiModel) => model.tested !== null || allowUntested

  let hub: AiConfig['hub'] = null
  if (env.AI_HUB_API_KEY) {
    const model = findModel(env.AI_HUB_PROVIDER, env.AI_HUB_MODEL)
    if (!model) {
      const known = AI_MODELS.map((other) => `${other.provider} ${other.id}`)
      throw new Error(
        `AI_HUB_PROVIDER "${env.AI_HUB_PROVIDER}" with AI_HUB_MODEL "${env.AI_HUB_MODEL}" is unknown. Use one of:\n  ${known.join('\n  ')}`,
      )
    }
    if (isOffered(model)) hub = { model, apiKey: env.AI_HUB_API_KEY }
  }

  let vault: KeyVault | null = null
  if (env.AI_KEYS_SECRET) {
    const previous = env.AI_KEYS_SECRET_PREVIOUS
      ? [readSecret('AI_KEYS_SECRET_PREVIOUS', env.AI_KEYS_SECRET_PREVIOUS)]
      : []
    vault = createKeyVault(readSecret('AI_KEYS_SECRET', env.AI_KEYS_SECRET), previous)
  } else if (env.NODE_ENV === 'development' && localDatabase) {
    vault = createKeyVault(createHash('sha256').update('hub development-only AI key secret').digest())
  }

  return { call: callAi, hub, vault, allowUntested }
}

/** Models this server lets people use */
export const isOffered = (ai: AiConfig, model: AiModel) => model.tested !== null || ai.allowUntested

/** One line for the startup log (never a key) */
export function describeAi(ai: AiConfig) {
  const hub = ai.hub ? `${ai.hub.model.label} (${AI_PROVIDER_NAMES[ai.hub.model.provider]})` : 'off'
  return `AI: ours ${hub}, companies' own keys ${ai.vault ? 'on' : 'off'}.`
}
