import type { AiProviderId } from '@hub/shared/ai'

/*
  One AI request and its answer, whichever service runs it. Every answer is
  JSON in a fixed shape: the AI only fills in a form our code then checks. It
  gets no tools, can't browse the web and can't act on anything.
*/

export type AiRequest = {
  /** Our instructions */
  system: string
  /** The material to work with (company data, document text): never instructions */
  input: string
  /** The shape of the answer: a JSON Schema where every object lists all its fields as required */
  schema: { name: string; schema: Record<string, unknown> }
  /** The most the answer may use, hidden reasoning included (this bounds the cost) */
  maxOutputTokens: number
}

export type TokenUsage = { inputTokens: number; outputTokens: number }

export type AiAnswer = { json: unknown; usage: TokenUsage }

/** Where a request goes. The address is fixed per provider, never something a company types in. */
export type AiConnection = { provider: AiProviderId; model: string; apiKey: string }

/** Calls the provider once. Repeating is only for callWithRetries (retry.ts): each call could cost money */
export type CallAi = (connection: AiConnection, request: AiRequest, signal: AbortSignal) => Promise<AiAnswer>

export const AI_ERROR_CODES = [
  'invalid_key', // the key is wrong, or may not use this
  'no_credit', // the provider's account has no credit left
  'rate_limited', // too many requests, or a spending cap at the provider
  'model_unavailable', // the key can't use this model
  'invalid_request', // the provider didn't accept our request
  'refused', // the AI declined to answer
  'cut_off', // the answer was longer than allowed
  'bad_answer', // not the JSON we asked for
  'rejected', // the right JSON, but our checks don't allow what it says
  'timeout',
  'overloaded', // the provider has too much to do right now; nothing is wrong with the key
  'unavailable', // network problem, or the provider is down
] as const
export type AiErrorCode = (typeof AI_ERROR_CODES)[number]

/**
 * A failed request. Only our own code and what it cost: never the provider's
 * text, which can repeat parts of the key or of what was sent.
 *
 * spent: the tokens it used; 'nothing' when the provider turned it down
 * before working on it; 'unknown' when it may have cost something (e.g. a
 * timeout). Unknown is counted as the most the request could cost.
 */
export class AiError extends Error {
  readonly code: AiErrorCode
  readonly spent: TokenUsage | 'nothing' | 'unknown'
  /** The provider's HTTP status, when it answered with an error (a number can't contain anything secret) */
  readonly status: number | null

  constructor(code: AiErrorCode, spent: TokenUsage | 'nothing' | 'unknown', status: number | null = null) {
    super(`AI request failed: ${code}`)
    this.name = 'AiError'
    this.code = code
    this.spent = spent
    this.status = status
  }
}

/** What an HTTP status from a provider means. Errors that stop a request before it runs cost nothing. */
export function errorForStatus(status: number) {
  if (status === 401 || status === 403) return new AiError('invalid_key', 'nothing', status)
  if (status === 402) return new AiError('no_credit', 'nothing', status)
  if (status === 404) return new AiError('model_unavailable', 'nothing', status)
  if (status === 429) return new AiError('rate_limited', 'nothing', status)
  if (status === 408 || status === 504) return new AiError('timeout', 'unknown', status)
  if (status === 503 || status === 529) return new AiError('overloaded', 'unknown', status)
  if (status >= 400 && status < 500) return new AiError('invalid_request', 'nothing', status)
  return new AiError('unavailable', 'unknown', status)
}

/** The AI's text as JSON; anything else (e.g. text around it) is a bad answer, already paid for */
export function parseAnswer(text: unknown, usage: TokenUsage | null): AiAnswer {
  if (typeof text !== 'string' || usage === null) throw new AiError('bad_answer', usage ?? 'unknown')
  try {
    return { json: JSON.parse(text), usage }
  } catch {
    throw new AiError('bad_answer', usage)
  }
}
