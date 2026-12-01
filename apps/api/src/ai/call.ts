import { ANTHROPIC_URL, callAnthropic } from './anthropic'
import { CHAT_COMPLETIONS_URLS, callChatCompletions, isChatCompletionsProvider } from './chat-completions'
import { findModel } from './models'
import { OPENAI_RESPONSES_URL, callOpenAi } from './openai-responses'
import { AiError, type CallAi } from './types'

/**
 * Sends a request to its provider (tests use a fake instead). The addresses
 * are fixed here: a company can't choose one, because a server that fetches
 * any address it's given can be made to open private systems.
 */
export const callAi: CallAi = (connection, request, signal) => {
  const { provider, apiKey } = connection
  const model = findModel(provider, connection.model)
  if (!model) throw new AiError('model_unavailable', 'nothing')

  if (isChatCompletionsProvider(provider)) {
    return callChatCompletions(CHAT_COMPLETIONS_URLS[provider], { provider, model, apiKey, request, signal })
  }
  if (provider === 'openai') return callOpenAi(OPENAI_RESPONSES_URL, { model, apiKey, request, signal })
  return callAnthropic(ANTHROPIC_URL, { model, apiKey, request, signal })
}
