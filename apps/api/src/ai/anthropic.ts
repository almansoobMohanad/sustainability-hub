import Anthropic from '@anthropic-ai/sdk'
import type { AiModel } from './models'
import { AiError, errorForStatus, parseAnswer, type AiAnswer, type AiRequest } from './types'

/*
  Anthropic's Messages API, through its official SDK.

  - None of the SDK's automatic retries: each one could cost money (see retry.ts).
  - Only the key we pass in is used. The SDK would otherwise also pick up
    credentials from the server's environment (ANTHROPIC_AUTH_TOKEN) and its
    address (ANTHROPIC_BASE_URL), so both are set explicitly.
  - No fallback to another model when the AI declines: people chose this model
    and the limits use its price, so it's an ordinary error.
*/

export const ANTHROPIC_URL = 'https://api.anthropic.com'

export async function callAnthropic(
  baseURL: string,
  { model, apiKey, request, signal }: { model: AiModel; apiKey: string; request: AiRequest; signal: AbortSignal },
): Promise<AiAnswer> {
  const client = new Anthropic({
    apiKey,
    authToken: null,
    baseURL,
    maxRetries: 0,
    logLevel: 'off',
    fetchOptions: { redirect: 'error' },
  })

  let message: Anthropic.Message
  try {
    message = await client.messages.create(
      {
        model: model.id,
        max_tokens: request.maxOutputTokens,
        system: request.system,
        messages: [{ role: 'user', content: request.input }],
        output_config: {
          format: { type: 'json_schema', schema: request.schema.schema },
          ...(model.reasoning ? { effort: model.reasoning } : {}),
        },
      },
      { signal },
    )
  } catch (error) {
    // Most specific first: in this SDK a connection error is also an APIError
    if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
      throw new AiError('timeout', 'unknown')
    }
    if (error instanceof Anthropic.APIConnectionError) throw new AiError('unavailable', 'unknown')
    if (error instanceof Anthropic.APIError && typeof error.status === 'number') throw errorForStatus(error.status)
    throw new AiError(signal.aborted ? 'timeout' : 'unavailable', 'unknown')
  }

  const usage = {
    // We don't use prompt caching, but count those tokens if they ever appear
    inputTokens:
      message.usage.input_tokens +
      (message.usage.cache_creation_input_tokens ?? 0) +
      (message.usage.cache_read_input_tokens ?? 0),
    outputTokens: message.usage.output_tokens,
  }
  // Check why it stopped before reading the text
  if (message.stop_reason === 'refusal') throw new AiError('refused', usage)
  if (message.stop_reason === 'max_tokens') throw new AiError('cut_off', usage)
  const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
  return parseAnswer(text, usage)
}
