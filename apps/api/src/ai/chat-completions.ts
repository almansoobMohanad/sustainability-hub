import type { AiModel } from './models'
import { asArray, asCount, asRecord, postJson } from './http'
import { AiError, errorForStatus, parseAnswer, type AiAnswer, type AiRequest, type TokenUsage } from './types'

/*
  "Chat completions": OpenAI's older API, which DeepInfra, OpenRouter and
  Google Gemini also offer. They differ only in the address and a few settings.
*/

export const CHAT_COMPLETIONS_URLS = {
  deepinfra: 'https://api.deepinfra.com/v1/openai/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
} as const

export type ChatCompletionsProvider = keyof typeof CHAT_COMPLETIONS_URLS

export function isChatCompletionsProvider(provider: string): provider is ChatCompletionsProvider {
  return Object.hasOwn(CHAT_COMPLETIONS_URLS, provider)
}

function settingsFor(provider: ChatCompletionsProvider, model: AiModel) {
  if (provider !== 'openrouter') return model.reasoning ? { reasoning_effort: model.reasoning } : {}
  return {
    ...(model.reasoning ? { reasoning: { effort: model.reasoning } } : {}),
    // OpenRouter passes the request on to another host: only to ones that store
    // nothing and don't collect data, support everything we ask for (the fixed
    // JSON shape), and cost at most what we reserve for it
    provider: {
      zdr: true,
      data_collection: 'deny',
      require_parameters: true,
      max_price: { prompt: model.inputUsdPerMillion, completion: model.outputUsdPerMillion },
    },
  }
}

/**
 * Google answers a wrong key with 400, like any other bad request, and only
 * the text tells them apart (seen on 2026-12-01: "Please pass a valid API
 * key", "Invalid Auth key."). It doesn't charge for requests it answers with
 * an HTTP error (its billing page, same day), so an overload can be repeated.
 */
function googleError(status: number, text: string) {
  const isKeyProblem = status === 400 && /\b(?:api|auth) key\b/i.test(text)
  return new AiError(isKeyProblem ? 'invalid_key' : errorForStatus(status).code, 'nothing', status)
}

function readUsage(answer: Record<string, unknown>): TokenUsage | null {
  const usage = asRecord(answer.usage)
  const input = asCount(usage.prompt_tokens)
  const output = asCount(usage.completion_tokens)
  if (input === null || output === null) return null
  // Hidden reasoning is billed as output, but some services only include it in the total
  const total = asCount(usage.total_tokens) ?? 0
  return { inputTokens: input, outputTokens: Math.max(output, total - input) }
}

export async function callChatCompletions(
  url: string,
  {
    provider,
    model,
    apiKey,
    request,
    signal,
  }: { provider: ChatCompletionsProvider; model: AiModel; apiKey: string; request: AiRequest; signal: AbortSignal },
): Promise<AiAnswer> {
  const answer = await postJson(url, {
    signal,
    errorFor: provider === 'google' ? googleError : undefined,
    headers: { Authorization: `Bearer ${apiKey}` },
    body: {
      model: model.id,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.input },
      ],
      max_tokens: request.maxOutputTokens,
      response_format: {
        type: 'json_schema',
        json_schema: { name: request.schema.name, strict: true, schema: request.schema.schema },
      },
      ...settingsFor(provider, model),
    },
  })

  const usage = readUsage(answer)
  const spent = usage ?? 'unknown'
  // Some services answer 200 with an error inside
  if (answer.error) throw new AiError('unavailable', spent)
  const choice = asRecord(asArray(answer.choices)[0])
  const message = asRecord(choice.message)
  if (choice.finish_reason === 'length') throw new AiError('cut_off', spent)
  if (choice.finish_reason === 'content_filter' || message.refusal) throw new AiError('refused', spent)
  if (choice.finish_reason === 'error') throw new AiError('unavailable', spent)
  return parseAnswer(message.content, usage)
}
