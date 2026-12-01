/*
  AI drafting: what the API (which enforces it) and the app (labels, forms)
  both need. The models, their prices and how to call them are in the API only
  (apps/api/src/ai).

  A company uses one of two connections, never both, and the app never
  switches between them by itself:
    hub   "our AI": our own account with a model host, within an allowance we give
    own   the company's own API key, billed to them by the provider
*/

export const AI_MODES = ['off', 'hub', 'own'] as const
export type AiMode = (typeof AI_MODES)[number]

/** Every service the API can call. Stored with usage and keys: never rename one. */
export const AI_PROVIDERS = ['deepinfra', 'openai', 'anthropic', 'google', 'openrouter'] as const
export type AiProviderId = (typeof AI_PROVIDERS)[number]

/** The services a company can use its own key with */
export const OWN_KEY_PROVIDERS = ['openrouter', 'openai', 'anthropic', 'google'] as const
export type OwnKeyProvider = (typeof OWN_KEY_PROVIDERS)[number]

export function isAiProvider(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (AI_PROVIDERS as readonly string[]).includes(value)
}

export function isOwnKeyProvider(value: unknown): value is OwnKeyProvider {
  return typeof value === 'string' && (OWN_KEY_PROVIDERS as readonly string[]).includes(value)
}

export const AI_PROVIDER_NAMES: Record<AiProviderId, string> = {
  deepinfra: 'DeepInfra',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  openrouter: 'OpenRouter',
}

/**
 * Something people must know BEFORE they save a key of this provider
 * (checked in the provider's own terms, 2026-12-01).
 */
export const AI_PROVIDER_WARNINGS: Partial<Record<AiProviderId, string>> = {
  google:
    'Use a key from a Google Cloud project with billing turned on. On the free plan, Google may use what you send to improve its products, and people may read it.',
}

export const AI_LIMITS = {
  /** Own key: the monthly limit people can set, in US dollars */
  minMonthlyUsd: 1,
  maxMonthlyUsd: 1000,
  /** Own key: the limit a newly added key starts with */
  defaultMonthlyUsd: 10,
  minKeyLength: 20,
  maxKeyLength: 400,
} as const

/**
 * Which version of the "what is sent, and to whom" text people agree to when
 * turning AI on; stored with their agreement. Raise it when that text changes
 * in a way that matters.
 */
export const AI_AGREEMENT_VERSION = 1

/** An API key as pasted: no spaces or line breaks (a copied line break would break the request) */
export function parseApiKey(text: string): { ok: true; key: string } | { ok: false; message: string } {
  const key = text.trim()
  if (key === '') return { ok: false, message: 'Enter the API key' }
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, message: "An API key can't contain spaces or special characters" }
  if (key.length < AI_LIMITS.minKeyLength) return { ok: false, message: 'This is too short to be an API key' }
  if (key.length > AI_LIMITS.maxKeyLength) return { ok: false, message: 'This is too long to be an API key' }
  return { ok: true, key }
}

/** How much of a monthly amount is used, as whole percent: never "0%" or "100%" when that isn't quite true */
export function percentUsed(used: number, total: number) {
  if (total <= 0 || used >= total) return 100
  if (used <= 0) return 0
  return Math.min(99, Math.max(1, Math.round((used / total) * 100)))
}
