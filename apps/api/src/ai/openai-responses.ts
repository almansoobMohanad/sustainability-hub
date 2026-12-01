import type { AiModel } from './models'
import { asArray, asCount, asRecord, postJson } from './http'
import { AiError, parseAnswer, type AiAnswer, type AiRequest, type TokenUsage } from './types'

/*
  OpenAI's Responses API: the one its documentation describes for current
  models. `store: false`: OpenAI doesn't keep the response for later use (its
  30-day abuse-monitoring logs still apply, unless the account has an exception).
*/

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses'

function readUsage(answer: Record<string, unknown>): TokenUsage | null {
  const usage = asRecord(answer.usage)
  const inputTokens = asCount(usage.input_tokens)
  const outputTokens = asCount(usage.output_tokens) // hidden reasoning included
  return inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens }
}

export async function callOpenAi(
  url: string,
  { model, apiKey, request, signal }: { model: AiModel; apiKey: string; request: AiRequest; signal: AbortSignal },
): Promise<AiAnswer> {
  const answer = await postJson(url, {
    signal,
    headers: { Authorization: `Bearer ${apiKey}` },
    body: {
      model: model.id,
      store: false,
      instructions: request.system,
      input: request.input,
      max_output_tokens: request.maxOutputTokens,
      text: {
        format: { type: 'json_schema', name: request.schema.name, strict: true, schema: request.schema.schema },
      },
      ...(model.reasoning ? { reasoning: { effort: model.reasoning } } : {}),
    },
  })

  const usage = readUsage(answer)
  const spent = usage ?? 'unknown'
  if (answer.status === 'incomplete') {
    const { reason } = asRecord(answer.incomplete_details)
    throw new AiError(reason === 'content_filter' ? 'refused' : 'cut_off', spent)
  }
  if (answer.status !== 'completed') throw new AiError('unavailable', spent)

  // The answer is a list: reasoning first (empty for us), then the message with its text
  const parts = asArray(answer.output)
    .map(asRecord)
    .filter((item) => item.type === 'message')
    .flatMap((item) => asArray(item.content).map(asRecord))
  if (parts.some((part) => part.type === 'refusal')) throw new AiError('refused', spent)
  const texts = parts.filter((part) => part.type === 'output_text').map((part) => part.text)
  return parseAnswer(texts.length > 0 ? texts.join('') : undefined, usage)
}
