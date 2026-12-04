import type { AiProviderId } from '@hub/shared/ai'
import type { AiRequest, TokenUsage } from './types'

/*
  Every model the API may call, and what it costs. Nothing outside this list
  can be used, so a price is always known before a request is sent.

  `tested`: the date a person compared its drafts (tools/ai-compare.ts) and
  found them good enough. Untested models are only offered when
  AI_ALLOW_UNTESTED_MODELS is on (the default in development, off in
  production).

  Prices: US dollars per million tokens, from each provider's own pages or API
  on 2026-12-01. They protect the monthly limits, so when there's doubt the
  HIGHER price is here. Check them when adding a model, and every few months.

  `reasoning`: how much hidden thinking to ask for (it's billed as output).
  'low' is plenty for short texts from given facts; undefined = the model
  doesn't have the setting.
*/

export type AiModel = {
  provider: AiProviderId
  /** The provider's own name for it, exactly */
  id: string
  label: string
  inputUsdPerMillion: number
  outputUsdPerMillion: number
  reasoning?: 'low'
  tested: string | null
}

export const AI_MODELS: readonly AiModel[] = [
  // Our AI (AI_HUB_PROVIDER + AI_HUB_MODEL). OpenAI's standard prices, checked 2026-12-04 on its model
  // and pricing pages. Prompts over 272,000 tokens cost more; ours are far smaller (MAX_INPUT_BYTES).
  {
    provider: 'openai',
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.5,
    reasoning: 'low',
    // 19 cases x 3 (ai-reports/comparison-2026-12-04T01-32-37.md): good in English and Malay. Weak spot: a contradiction
    // between two texts is sometimes written anyway (always listed under "missing"). Malay wording still to be checked.
    tested: '2026-12-04',
  },
  // DeepInfra's list prices: it had a 25% discount on Qwen, which can end at any time.
  {
    provider: 'deepinfra',
    id: 'Qwen/Qwen3.8-27B',
    label: 'Qwen3.8 27B',
    inputUsdPerMillion: 0.2,
    outputUsdPerMillion: 2.5,
    reasoning: 'low',
    tested: null,
  },
  {
    provider: 'deepinfra',
    id: 'mistralai/Mistral-Small-3.2-24B-Instruct-2506',
    label: 'Mistral Small 3.2',
    inputUsdPerMillion: 0.075,
    outputUsdPerMillion: 0.2,
    tested: null,
  },

  // Companies' own keys.
  // OpenRouter passes requests on to a host it chooses: these are the most we let
  // that host charge (max_price in chat-completions.ts).
  {
    provider: 'openrouter',
    id: 'qwen/qwen3.8-27b',
    label: 'Qwen3.8 27B',
    inputUsdPerMillion: 0.5,
    outputUsdPerMillion: 3.5,
    reasoning: 'low',
    tested: null,
  },
  {
    provider: 'openrouter',
    id: 'mistralai/mistral-small-3.2-24b-instruct',
    label: 'Mistral Small 3.2',
    inputUsdPerMillion: 0.2,
    outputUsdPerMillion: 0.6,
    tested: null,
  },
  {
    provider: 'openai',
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    inputUsdPerMillion: 2, // prompts over 272,000 tokens cost more; ours are far smaller (MAX_INPUT_BYTES)
    outputUsdPerMillion: 10,
    reasoning: 'low',
    tested: null,
  },
  {
    provider: 'anthropic',
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    inputUsdPerMillion: 4,
    outputUsdPerMillion: 20,
    reasoning: 'low',
    tested: null,
  },
  {
    provider: 'anthropic',
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 10,
    reasoning: 'low',
    tested: null,
  },
  {
    provider: 'google',
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    inputUsdPerMillion: 1.5, // the price from 1 January 2027 (half of it until then)
    outputUsdPerMillion: 7.5,
    reasoning: 'low',
    tested: null,
  },
  {
    // Smaller and cheaper. Gemini 3.8 Flash was often overloaded in autumn 2026, so there's another one to try.
    provider: 'google',
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    inputUsdPerMillion: 0.3,
    outputUsdPerMillion: 2.5,
    reasoning: 'low',
    tested: null,
  },
]

export function findModel(provider: string, id: string): AiModel | undefined {
  return AI_MODELS.find((model) => model.provider === provider && model.id === id)
}

/** The most text one request may contain, instructions included (about 50,000 words) */
export const MAX_INPUT_BYTES = 250_000

/** What tokens cost, in millionths of a US dollar, rounded up. (1 dollar per million tokens = 1 micro-dollar per token.) */
export function costOf(model: AiModel, { inputTokens, outputTokens }: TokenUsage) {
  // Rounded first to a billionth, so floating-point noise (0.30000000000000004) can't add a whole unit
  const exact = inputTokens * model.inputUsdPerMillion + outputTokens * model.outputUsdPerMillion
  return Math.ceil(Number(exact.toFixed(6)))
}

export function inputBytes(request: AiRequest) {
  return Buffer.byteLength(request.system + request.input + JSON.stringify(request.schema), 'utf8')
}

/**
 * The most a request can cost: reserved before it's sent. The exact number of
 * input tokens is only known afterwards, but a token is never less than one
 * byte of text, so the number of bytes (plus room for what providers add
 * around it) is always enough.
 */
export function highestCost(model: AiModel, request: AiRequest) {
  return costOf(model, { inputTokens: inputBytes(request) + 2_000, outputTokens: request.maxOutputTokens })
}
