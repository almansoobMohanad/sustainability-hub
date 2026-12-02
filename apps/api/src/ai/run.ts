import { z } from 'zod'
import type { Database } from '@hub/db'
import { AI_PROVIDER_NAMES } from '@hub/shared/ai'
import type { AiConfig } from './config'
import type { AiModel } from './models'
import { callWithRetries } from './retry'
import { AiError, type AiAnswer, type AiConnection, type AiErrorCode, type AiRequest } from './types'
import {
  MAX_KEY_TESTS_PER_HOUR,
  MAX_PER_HOUR,
  beginUsage,
  finishUsage,
  type AiRefusal,
  type ConnectionKind,
} from './usage'

/*
  The one way to use AI: every feature calls runAi. It picks the company's
  connection, checks the limits, calls the provider (again only after an
  overload that costs nothing, see retry.ts), checks the answer's shape and
  records what it cost. People's permissions are checked by the
  routes before this.
*/

/** Below the 60 seconds a Vercel function may take (tools/vercel-output.ts), with time left to save the result */
export const DEFAULT_TIMEOUT_MS = 45_000

/** A problem to show people, ready to send as the API's answer */
export type AiFailure = { status: 400 | 409 | 429 | 502; code: string; message: string }

const REFUSALS: Record<AiRefusal, AiFailure> = {
  off: { status: 409, code: 'ai_off', message: 'AI is off. An Admin can turn it on in Company settings.' },
  hub_unavailable: { status: 409, code: 'ai_unavailable', message: "Our AI isn't available right now." },
  hub_paused: {
    status: 409,
    code: 'ai_paused',
    message: 'Our AI is paused at the moment. You can still write the text yourself, or use your own API key.',
  },
  no_allowance: {
    status: 409,
    code: 'ai_no_allowance',
    message: 'Your company has no AI allowance yet. Ask us for one, or use your own API key.',
  },
  allowance_used: {
    status: 409,
    code: 'ai_allowance_used',
    message: "There isn't enough of this month's AI allowance left for this. It starts again next month.",
  },
  own_limit_reached: {
    status: 409,
    code: 'ai_limit_reached',
    message: "This could go over your company's monthly limit for its API key. An Admin can change the limit in Company settings.",
  },
  key_missing: {
    status: 409,
    code: 'ai_key_missing',
    message: "Your company's API key is missing. An Admin can add one in Company settings.",
  },
  key_unreadable: {
    status: 409,
    code: 'ai_key_unreadable',
    message: "Your company's saved API key can't be opened any more. An Admin needs to add it again in Company settings.",
  },
  model_not_offered: {
    status: 409,
    code: 'ai_model_not_offered',
    message: "This AI model isn't available. An Admin can choose another one in Company settings.",
  },
  too_long: { status: 400, code: 'ai_too_long', message: 'This is too much text for one AI request.' },
  already_running: {
    status: 409,
    code: 'ai_already_running',
    message: 'This is already being drafted. Wait a moment, then reload the page.',
  },
  too_many_running: {
    status: 429,
    code: 'ai_busy',
    message: 'Your company already has AI requests running. Try again when they finish.',
  },
  too_many_requests: {
    status: 429,
    code: 'ai_too_many_requests',
    message: `A company can make ${MAX_PER_HOUR} AI requests an hour. Try again later.`,
  },
  too_many_key_tests: {
    status: 429,
    code: 'ai_too_many_key_tests',
    message: `You can test API keys ${MAX_KEY_TESTS_PER_HOUR} times an hour. Try again later.`,
  },
}

function failureFor(code: AiErrorCode, kind: ConnectionKind, model: AiModel): AiFailure {
  const provider = AI_PROVIDER_NAMES[model.provider]
  const own = kind === 'own'
  switch (code) {
    case 'invalid_key':
      if (own) {
        return { status: 400, code: 'ai_invalid_key', message: `${provider} didn't accept this API key, or the key isn't allowed to do this.` }
      }
      break
    case 'no_credit':
      if (own) return { status: 400, code: 'ai_no_credit', message: `This ${provider} account has no credit left.` }
      break
    case 'model_unavailable':
      if (own) {
        // OpenRouter also answers this when no host meets our privacy and price rules
        return { status: 400, code: 'ai_model_unavailable', message: `${model.label} isn't available with this ${provider} key right now.` }
      }
      break
    case 'rate_limited':
      return {
        status: 429,
        code: 'ai_rate_limited',
        message: own
          ? `${provider} is limiting this account's requests. Check its limits and credit, or try again later.`
          : 'Our AI is busy. Try again in a few minutes.',
      }
    case 'refused':
      return { status: 502, code: 'ai_refused', message: 'The AI declined to answer. Change the text it works with and try again.' }
    case 'cut_off':
      return { status: 502, code: 'ai_cut_off', message: "The AI's answer was too long, so it wasn't kept. Try again." }
    case 'bad_answer':
      return { status: 502, code: 'ai_bad_answer', message: "The AI's answer couldn't be used, so it wasn't kept. Try again." }
    case 'rejected':
      return {
        status: 502,
        code: 'ai_rejected',
        message: "The AI's draft was empty or broke our rules (for example, a made-up source), so it wasn't saved. Try again.",
      }
    case 'timeout':
      return {
        status: 502,
        code: 'ai_timeout',
        message: own
          ? `${model.label} took too long to answer. Try again in a few minutes, or choose another model.`
          : 'Our AI took too long to answer. Try again in a few minutes.',
      }
    case 'overloaded':
      return {
        status: 502,
        code: 'ai_overloaded',
        message: own
          ? `${provider} says ${model.label} is overloaded right now. Try again in a few minutes, or choose another model.`
          : 'Our AI is busy. Try again in a few minutes.',
      }
    case 'invalid_request':
      // Trying again wouldn't help
      if (own) {
        return {
          status: 502,
          code: 'ai_invalid_request',
          message: `${provider} didn't accept our request. Check that your account can use ${model.label} (billing, country). If it can, please report this to us.`,
        }
      }
      break
    case 'unavailable':
      break
  }
  return {
    status: 502,
    code: 'ai_unavailable',
    message: own ? `${provider} couldn't answer. Try again later.` : "Our AI isn't available right now. Try again later.",
  }
}

export type AiResult<T> = { ok: true; data: T; kind: ConnectionKind; model: AiModel } | { ok: false; failure: AiFailure }

/** The JSON Schema providers get for a Zod schema. Every field must be required (no .optional()): strict mode needs that. */
export function answerSchema(name: string, schema: z.ZodType): AiRequest['schema'] {
  const jsonSchema: Record<string, unknown> = { ...z.toJSONSchema(schema) }
  delete jsonSchema.$schema // only says which version of JSON Schema it is; not every provider accepts it
  return { name, schema: jsonSchema }
}

export async function runAi<T>(
  { db, ai }: { db: Database; ai: AiConfig },
  {
    companyId,
    userId,
    feature,
    system,
    input,
    name,
    schema,
    maxOutputTokens,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    candidate,
    exclusive,
    accept,
  }: {
    companyId: string
    userId: string
    feature: string
    /** Only one request of this company for this feature at a time */
    exclusive?: boolean
    /**
     * Our checks of what the answer says. Refused answers fail like any other
     * (so when our AI writes one, the company doesn't pay for it).
     */
    accept?: (data: T) => boolean
    system: string
    input: string
    /** The answer's name (letters and _) and shape */
    name: string
    schema: z.ZodType<T>
    maxOutputTokens: number
    timeoutMs?: number
    candidate?: AiConnection
  },
): Promise<AiResult<T>> {
  const request: AiRequest = { system, input, schema: answerSchema(name, schema), maxOutputTokens }
  const begun = await beginUsage(db, ai, { companyId, userId, feature, exclusive, request, candidate })
  if (!begun.ok) return { ok: false, failure: REFUSALS[begun.reason] }

  let answer: AiAnswer
  let data: T
  try {
    answer = await callWithRetries(ai.call, begun.connection, request, AbortSignal.timeout(timeoutMs))
    const checked = schema.safeParse(answer.json)
    if (!checked.success) throw new AiError('bad_answer', answer.usage)
    data = checked.data
    if (accept && !accept(data)) throw new AiError('rejected', answer.usage)
  } catch (caught) {
    // Anything unexpected may have happened after the provider got the request
    const error = caught instanceof AiError ? caught : new AiError('unavailable', 'unknown')
    if (error !== caught) console.error(`Unexpected ${caught instanceof Error ? caught.name : 'error'} in an AI request`)
    await finishUsage(db, begun, { error })
    // For whoever runs the server: the code only, never the provider's text, the key or the data
    const status = error.status === null ? '' : `, HTTP ${error.status}`
    console.warn(`AI request failed: ${error.code}${status} (${begun.kind}, ${begun.model.provider}, ${begun.model.id}, ${feature}, usage ${begun.usageId})`)
    return { ok: false, failure: failureFor(error.code, begun.kind, begun.model) }
  }
  await finishUsage(db, begun, { usage: answer.usage })
  return { ok: true, data, kind: begun.kind, model: begun.model }
}

const TestAnswer = z.object({ ok: z.boolean() })

/** Failures that say nothing about the key: people would otherwise look for a mistake in it */
const NOT_THE_KEY = new Set(['ai_timeout', 'ai_overloaded', 'ai_unavailable'])

/**
 * A tiny real request, to check that a key (saved or not) works with a model
 * and gives the JSON we need. `saved`: what a failure means for the key.
 */
export async function testConnection(
  deps: { db: Database; ai: AiConfig },
  { saved, ...who }: { companyId: string; userId: string; candidate: AiConnection; saved: boolean },
): Promise<AiResult<unknown>> {
  const result = await runAi(deps, {
    ...who,
    feature: 'key_test',
    system: 'You check that a connection works. Answer only with the JSON you are asked for.',
    input: 'Set "ok" to true.',
    name: 'connection_test',
    schema: TestAnswer,
    maxOutputTokens: 1_000, // room for hidden reasoning; the answer itself is a few tokens
  })
  if (result.ok || !NOT_THE_KEY.has(result.failure.code)) return result
  const meaning = saved
    ? "This doesn't mean your key is wrong: it's still saved."
    : "This doesn't mean your key is wrong, but it hasn't been saved."
  return { ok: false, failure: { ...result.failure, message: `${result.failure.message} ${meaning}` } }
}
