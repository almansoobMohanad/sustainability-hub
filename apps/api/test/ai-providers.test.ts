import { randomBytes } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { callAnthropic } from '../src/ai/anthropic'
import { callChatCompletions, type ChatCompletionsProvider } from '../src/ai/chat-completions'
import { createAiConfig, describeAi } from '../src/ai/config'
import { createKeyVault, parseVaultSecret } from '../src/ai/key-vault'
import { AI_MODELS, costOf, findModel, highestCost } from '../src/ai/models'
import { callOpenAi } from '../src/ai/openai-responses'
import { callWithRetries } from '../src/ai/retry'
import { answerSchema } from '../src/ai/run'
import { AiError, type AiRequest, type CallAi } from '../src/ai/types'

/*
  How each provider is called and its answers are read, against a small local
  server that stands in for it (shaped after their documentation; a real key
  still has to prove it). Plus the key encryption and the configuration.
*/

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body: any }
let seen: Seen[] = []
let respond: (response: ServerResponse) => void
const json = (body: unknown, status = 200) => (response: ServerResponse) => {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

const server = createServer((request, response) => {
  let text = ''
  request.on('data', (chunk) => (text += chunk))
  request.on('end', () => {
    seen.push({ method: request.method, url: request.url, headers: request.headers, body: text ? JSON.parse(text) : null })
    respond(response)
  })
})
let base = ''
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})
beforeEach(() => {
  seen = []
})

const request: AiRequest = {
  system: 'Our instructions',
  input: 'The facts',
  schema: answerSchema('answer', z.object({ ok: z.boolean() })),
  maxOutputTokens: 500,
}
const apiKey = 'sk-test-key-1234567890'
const signal = () => AbortSignal.timeout(5_000)
const model = (provider: string, id: string) => findModel(provider, id)!

async function errorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(AiError)
  const { code, spent } = error as AiError
  return { code, spent }
}

/** One of each kind, all called the same way */
const CHAT_MODELS: Record<ChatCompletionsProvider, string> = {
  deepinfra: 'Qwen/Qwen3.8-27B',
  openrouter: 'qwen/qwen3.8-27b',
  google: 'gemini-3.8-flash',
}
const chat = (provider: ChatCompletionsProvider = 'deepinfra', id = CHAT_MODELS[provider], abort = signal()) =>
  callChatCompletions(`${base}/chat`, { provider, model: model(provider, id), apiKey, request, signal: abort })
const openai = () =>
  callOpenAi(`${base}/responses`, { model: model('openai', 'gpt-6.2-sol'), apiKey, request, signal: signal() })
const anthropic = (abort = signal()) =>
  callAnthropic(base, { model: model('anthropic', 'claude-opus-5-5'), apiKey, request, signal: abort })

describe('chat completions (DeepInfra, OpenRouter, Gemini)', () => {
  const answer = (choice: object, usage: object | undefined = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }) => ({
    choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' }, ...choice }],
    usage,
  })

  test('sends the instructions apart from the data, and the fixed JSON shape', async () => {
    respond = json(answer({}))
    expect(await chat()).toEqual({ json: { ok: true }, usage: { inputTokens: 20, outputTokens: 10 } })
    expect(seen).toHaveLength(1)
    expect(seen[0].headers.authorization).toBe(`Bearer ${apiKey}`)
    expect(seen[0].body).toEqual({
      model: 'Qwen/Qwen3.8-27B',
      messages: [
        { role: 'system', content: 'Our instructions' },
        { role: 'user', content: 'The facts' },
      ],
      max_tokens: 500,
      reasoning_effort: 'low',
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'answer',
          strict: true,
          schema: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
            required: ['ok'],
            additionalProperties: false,
          },
        },
      },
    })
  })

  test('a model without the setting gets no reasoning setting', async () => {
    respond = json(answer({}))
    await chat('deepinfra', 'mistralai/Mistral-Small-3.2-24B-Instruct-2506')
    expect(seen[0].body).not.toHaveProperty('reasoning_effort')
    expect(seen[0].body).not.toHaveProperty('provider')
  })

  test('OpenRouter may only use hosts that store nothing, at no more than the price we reserve', async () => {
    respond = json(answer({}))
    await chat('openrouter')
    const { inputUsdPerMillion, outputUsdPerMillion } = model('openrouter', CHAT_MODELS.openrouter)
    expect(seen[0].body.provider).toEqual({
      zdr: true,
      data_collection: 'deny',
      require_parameters: true,
      max_price: { prompt: inputUsdPerMillion, completion: outputUsdPerMillion },
    })
    expect(seen[0].body.reasoning).toEqual({ effort: 'low' })
  })

  test('hidden reasoning that is only in the total is counted', async () => {
    respond = json(answer({}, { prompt_tokens: 20, completion_tokens: 10, total_tokens: 430 }))
    expect((await chat('google')).usage).toEqual({ inputTokens: 20, outputTokens: 410 })
  })

  describe("Google's errors", () => {
    // What Google really answered on 2026-12-01, for made-up keys of different shapes
    test.each(['Please pass a valid API key', 'Invalid Auth key.', 'API key not valid. Please pass a valid API key.'])(
      'a wrong key is a 400, recognised by its text: %s',
      async (message) => {
        respond = json([{ error: { code: 400, message: `${message} ${apiKey}`, status: 'INVALID_ARGUMENT' } }], 400)
        const error = await chat('google').catch((reason: unknown) => reason)
        expect(error).toMatchObject({ code: 'invalid_key', spent: 'nothing', status: 400 })
        expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(apiKey)
      },
    )

    test('another 400 is not blamed on the key, however long its text is', async () => {
      respond = json([{ error: { code: 400, message: 'Unknown name "x"' } }], 400)
      expect(await errorOf(chat('google'))).toEqual({ code: 'invalid_request', spent: 'nothing' })
      respond = json([{ error: { code: 400, message: 'x'.repeat(100_000) } }], 400)
      expect(await errorOf(chat('google'))).toEqual({ code: 'invalid_request', spent: 'nothing' })
    })

    test('it charges nothing for HTTP errors; other providers might', async () => {
      respond = json({ error: { message: 'This model is currently experiencing high demand. API key' } }, 503)
      expect(await errorOf(chat('google'))).toEqual({ code: 'overloaded', spent: 'nothing' })
      expect(await errorOf(chat('deepinfra'))).toEqual({ code: 'overloaded', spent: 'unknown' })
    })
  })

  const used = { inputTokens: 20, outputTokens: 10 }
  test.each([
    ['cut off', answer({ finish_reason: 'length' }), { code: 'cut_off', spent: used }],
    ['filtered', answer({ finish_reason: 'content_filter' }), { code: 'refused', spent: used }],
    ['declined', answer({ message: { content: null, refusal: 'No.' } }), { code: 'refused', spent: used }],
    ['text around the JSON', answer({ message: { content: 'Sure! {"ok":true}' } }), { code: 'bad_answer', spent: used }],
    ['no text', answer({ message: {} }), { code: 'bad_answer', spent: used }],
    ['no token counts', { ...answer({}), usage: undefined }, { code: 'bad_answer', spent: 'unknown' }],
    ['impossible token counts', answer({}, { prompt_tokens: -5, completion_tokens: 1.5 }), { code: 'bad_answer', spent: 'unknown' }],
    ['an error inside a 200', { error: { message: `bad key ${apiKey}` } }, { code: 'unavailable', spent: 'unknown' }],
    ['not an object', [1, 2], { code: 'bad_answer', spent: 'unknown' }],
  ])('%s', async (_, body, expected) => {
    respond = json(body)
    expect(await errorOf(chat())).toEqual(expected)
  })
})

describe('OpenAI (Responses API)', () => {
  const usage = { input_tokens: 30, output_tokens: 12 }
  const used = { inputTokens: 30, outputTokens: 12 }
  const message = (...content: object[]) => ({
    status: 'completed',
    output: [{ type: 'reasoning', summary: [] }, { type: 'message', content }],
    usage,
  })

  test('asks it to store nothing, and reads the message after the reasoning', async () => {
    respond = json(message({ type: 'output_text', text: '{"ok":' }, { type: 'output_text', text: 'true}' }))
    expect(await openai()).toEqual({ json: { ok: true }, usage: used })
    expect(seen[0].headers.authorization).toBe(`Bearer ${apiKey}`)
    expect(seen[0].body).toMatchObject({
      model: 'gpt-6.2-sol',
      store: false,
      instructions: 'Our instructions',
      input: 'The facts',
      max_output_tokens: 500,
      reasoning: { effort: 'low' },
      text: { format: { type: 'json_schema', name: 'answer', strict: true } },
    })
  })

  test.each([
    ['cut off', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage }, { code: 'cut_off', spent: used }],
    ['filtered', { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, usage }, { code: 'refused', spent: used }],
    ['declined', message({ type: 'refusal', refusal: 'No.' }), { code: 'refused', spent: used }],
    ['failed', { status: 'failed', error: {} }, { code: 'unavailable', spent: 'unknown' }],
    ['no message', { status: 'completed', output: [], usage }, { code: 'bad_answer', spent: used }],
  ])('%s', async (_, body, expected) => {
    respond = json(body)
    expect(await errorOf(openai())).toEqual(expected)
  })
})

describe('Anthropic', () => {
  const used = { inputTokens: 25, outputTokens: 15 }
  const message = (changes: object = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: '{"ok":true}' },
    ],
    stop_reason: 'end_turn',
    usage: { input_tokens: 25, output_tokens: 15 },
    ...changes,
  })

  test('sends the request with the given key only', async () => {
    // Credentials of the server itself must never be used for a company
    process.env.ANTHROPIC_AUTH_TOKEN = 'server-token'
    process.env.ANTHROPIC_API_KEY = 'server-key'
    try {
      respond = json(message())
      expect(await anthropic()).toEqual({ json: { ok: true }, usage: used })
    } finally {
      delete process.env.ANTHROPIC_AUTH_TOKEN
      delete process.env.ANTHROPIC_API_KEY
    }
    expect(seen[0].url).toBe('/v1/messages')
    // (This SDK sends API keys as a bearer token, no longer as x-api-key)
    expect(seen[0].headers.authorization).toBe(`Bearer ${apiKey}`)
    expect(JSON.stringify(seen[0].headers)).not.toMatch(/server-(?:token|key)/)
    expect(seen[0].body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 500,
      system: 'Our instructions',
      messages: [{ role: 'user', content: 'The facts' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: request.schema.schema } },
    })
    for (const setting of ['thinking', 'temperature', 'tools', 'fallbacks']) {
      expect(seen[0].body).not.toHaveProperty(setting)
    }
  })

  test.each([
    ['cut off', { stop_reason: 'max_tokens' }, { code: 'cut_off', spent: used }],
    ['declined', { stop_reason: 'refusal', content: [] }, { code: 'refused', spent: used }],
    ['no text', { content: [] }, { code: 'bad_answer', spent: used }],
  ])('%s', async (_, changes, expected) => {
    respond = json(message(changes))
    expect(await errorOf(anthropic())).toEqual(expected)
  })
})

describe('every provider', () => {
  const calls = { chat: () => chat(), openai, anthropic: () => anthropic() }

  test.each(
    Object.keys(calls).flatMap((name) =>
      (
        [
          [400, 'invalid_request', 'nothing'],
          [401, 'invalid_key', 'nothing'],
          [402, 'no_credit', 'nothing'],
          [403, 'invalid_key', 'nothing'],
          [404, 'model_unavailable', 'nothing'],
          [429, 'rate_limited', 'nothing'],
          [500, 'unavailable', 'unknown'],
          [503, 'overloaded', 'unknown'],
          [529, 'overloaded', 'unknown'],
        ] as const
      ).map(([status, code, spent]) => [name as keyof typeof calls, status, code, spent] as const),
    ),
  )('%s: HTTP %i is %s, called once, without its text', async (name, status, code, spent) => {
    respond = json({ error: { message: `Incorrect API key provided: ${apiKey}` } }, status)
    const error = await calls[name]().catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code, spent, status })
    expect(`${String(error)} ${JSON.stringify(error)} ${(error as Error).stack}`).not.toContain(apiKey)
    expect(seen).toHaveLength(1) // no automatic retry: each could cost money
  })

  test.each(Object.keys(calls) as (keyof typeof calls)[])('%s: a redirect is not followed', async (name) => {
    respond = (response) => response.writeHead(307, { Location: `${base}/somewhere-else` }).end()
    expect((await errorOf(calls[name]())).code).toBe('unavailable')
    expect(seen).toHaveLength(1)
  })

  test.each([
    ['chat', (abort: AbortSignal) => chat('deepinfra', CHAT_MODELS.deepinfra, abort)],
    ['anthropic', (abort: AbortSignal) => anthropic(abort)],
  ] as const)('%s: no answer in time may still have cost something', async (_, call) => {
    respond = () => {} // never answers
    expect(await errorOf(call(AbortSignal.timeout(100)))).toEqual({ code: 'timeout', spent: 'unknown' })
  })

  test('an endless answer is stopped', async () => {
    respond = (response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      const chunk = 'x'.repeat(1_000_000)
      const send = () => {
        while (!response.destroyed && response.write(chunk));
        if (!response.destroyed) response.once('drain', send)
      }
      response.on('error', () => {})
      send()
    }
    expect(await errorOf(chat())).toEqual({ code: 'bad_answer', spent: 'unknown' })
  })
})

describe('trying again', () => {
  const connection = { provider: 'google' as const, model: 'gemini-3.8-flash', apiKey }
  const overloaded = () => new AiError('overloaded', 'nothing', 503)
  const good = { json: { ok: true }, usage: { inputTokens: 1, outputTokens: 1 } }
  const run = (call: CallAi, abort = signal(), waits = [1, 1]) => callWithRetries(call, connection, request, abort, waits)

  test('after an overload that costs nothing, at most twice', async () => {
    const call = vi.fn<CallAi>().mockRejectedValueOnce(overloaded()).mockRejectedValueOnce(overloaded()).mockResolvedValue(good)
    expect(await run(call)).toEqual(good)
    expect(call).toHaveBeenCalledTimes(3)

    const down = vi.fn<CallAi>().mockRejectedValue(overloaded())
    expect(await errorOf(run(down))).toEqual({ code: 'overloaded', spent: 'nothing' })
    expect(down).toHaveBeenCalledTimes(3)
  })

  test.each([
    ['an overload that may have cost something', new AiError('overloaded', 'unknown', 503)],
    ['a timeout', new AiError('timeout', 'unknown')],
    ['a timeout that costs nothing', new AiError('timeout', 'nothing', 504)],
    ['a wrong key', new AiError('invalid_key', 'nothing', 401)],
    ['a rate limit', new AiError('rate_limited', 'nothing', 429)],
    ['anything unexpected', new TypeError('x')],
  ])('never after %s', async (_, error) => {
    const call = vi.fn<CallAi>().mockRejectedValue(error)
    await expect(run(call)).rejects.toBe(error)
    expect(call).toHaveBeenCalledOnce()
  })

  test('not once the time is up: the overload stays the reason', async () => {
    const call = vi.fn<CallAi>().mockRejectedValue(overloaded())
    const started = Date.now()
    expect((await errorOf(run(call, AbortSignal.timeout(50), [10_000]))).code).toBe('overloaded')
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(call).toHaveBeenCalledOnce()
  })
})

describe('models and prices', () => {
  test('every model has sensible prices and appears once', () => {
    const names = AI_MODELS.map((entry) => `${entry.provider}:${entry.id}`)
    expect(new Set(names).size).toBe(names.length)
    for (const { inputUsdPerMillion, outputUsdPerMillion } of AI_MODELS) {
      expect(inputUsdPerMillion).toBeGreaterThan(0)
      expect(outputUsdPerMillion).toBeGreaterThanOrEqual(inputUsdPerMillion)
      expect(outputUsdPerMillion).toBeLessThan(100)
    }
  })

  test('costs are in micro-dollars, rounded up, without floating-point noise', () => {
    const qwen = model('deepinfra', 'Qwen/Qwen3.8-27B')
    expect(costOf(qwen, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(2_700_000) // US$2.70
    expect(costOf(qwen, { inputTokens: 1, outputTokens: 0 })).toBe(1)
    expect(costOf(qwen, { inputTokens: 0, outputTokens: 0 })).toBe(0)
    expect(costOf({ ...qwen, inputUsdPerMillion: 0.1 }, { inputTokens: 30, outputTokens: 0 })).toBe(3)
  })

  test('the reserved amount covers one token per byte, for any language', () => {
    const opus = model('anthropic', 'claude-opus-5-5')
    const malay = { ...request, input: 'Pelepasan gas rumah hijau. '.repeat(100) }
    const chinese = { ...request, input: '温室气体排放'.repeat(100) }
    for (const { input, ...rest } of [malay, chinese]) {
      const bytes = Buffer.byteLength(input)
      expect(highestCost(opus, { input, ...rest })).toBeGreaterThan(
        costOf(opus, { inputTokens: bytes, outputTokens: request.maxOutputTokens }),
      )
    }
  })
})

describe('the key vault', () => {
  const owner = { companyId: 'company-1', provider: 'openai' }
  const [secret, other] = [randomBytes(32), randomBytes(32)]

  test('opens what it encrypted, and encrypts differently every time', () => {
    const vault = createKeyVault(secret)
    const [first, second] = [vault.encrypt(apiKey, owner), vault.encrypt(apiKey, owner)]
    expect(first).not.toBe(second)
    expect(first).not.toContain(apiKey)
    expect(Buffer.from(first.split('.').at(-1)!, 'base64url').toString('latin1')).not.toContain('sk-')
    expect(vault.decrypt(first, owner)).toBe(apiKey)
    expect(vault.decrypt(second, owner)).toBe(apiKey)
  })

  test('only for the same company and provider, with the same secret, unchanged', () => {
    const vault = createKeyVault(secret)
    const stored = vault.encrypt(apiKey, owner)
    expect(vault.decrypt(stored, { ...owner, companyId: 'company-2' })).toBeNull()
    expect(vault.decrypt(stored, { ...owner, provider: 'anthropic' })).toBeNull()
    expect(createKeyVault(other).decrypt(stored, owner)).toBeNull()

    const parts = stored.split('.')
    for (let index = 0; index < parts.length; index++) {
      const changed = [...parts]
      changed[index] = (parts[index][0] === 'A' ? 'B' : 'A') + parts[index].slice(1)
      expect(vault.decrypt(changed.join('.'), owner), `part ${index}`).toBeNull()
    }
    // A shortened authentication tag would be far easier to forge
    const shortTag = [...parts]
    shortTag[3] = Buffer.from(parts[3], 'base64url').subarray(0, 4).toString('base64url')
    expect(vault.decrypt(shortTag.join('.'), owner)).toBeNull()
    for (const nonsense of ['', 'v1', 'v1.a.b.c', apiKey]) expect(vault.decrypt(nonsense, owner)).toBeNull()
  })

  test('after changing the secret, old keys still open and new ones use the new secret', () => {
    const before = createKeyVault(secret).encrypt(apiKey, owner)
    const vault = createKeyVault(other, [secret])
    expect(vault.decrypt(before, owner)).toBe(apiKey)
    const after = vault.encrypt(apiKey, owner)
    expect(createKeyVault(other).decrypt(after, owner)).toBe(apiKey)
    expect(createKeyVault(secret).decrypt(after, owner)).toBeNull()
  })

  test('the secret must be exactly 32 bytes of base64', () => {
    expect(parseVaultSecret(` ${secret.toString('base64')}\n`)).toEqual(secret)
    expect(parseVaultSecret(secret.toString('base64url'))).toEqual(secret)
    for (const wrong of ['', 'password', randomBytes(16).toString('base64'), randomBytes(64).toString('base64'), 'é'.repeat(43)]) {
      expect(parseVaultSecret(wrong), wrong).toBeNull()
    }
  })
})

describe('configuration', () => {
  const env = {
    NODE_ENV: 'production',
    AI_HUB_PROVIDER: 'deepinfra',
    AI_HUB_MODEL: 'Qwen/Qwen3.8-27B',
    AI_ALLOW_UNTESTED_MODELS: false,
  }
  const local = { localDatabase: true }

  test('production with nothing set has no AI', () => {
    const config = createAiConfig(env, local)
    expect(config).toMatchObject({ hub: null, vault: null })
    expect(describeAi(config)).toBe("AI: ours off, companies' own keys off.")
  })

  test('the built-in development secret is only for the database on this computer', () => {
    const development = { ...env, NODE_ENV: 'development' }
    expect(createAiConfig(development, local).vault).not.toBeNull()
    expect(createAiConfig(development, { localDatabase: false }).vault).toBeNull() // e.g. pnpm dev:supabase
    expect(createAiConfig({ ...env, NODE_ENV: 'test' }, local).vault).toBeNull()
  })

  test('our AI needs a key and a model that may be used, and the log shows no key', () => {
    const withKey = { ...env, AI_HUB_API_KEY: 'secret-hub-key', AI_ALLOW_UNTESTED_MODELS: true }
    const config = createAiConfig(withKey, local)
    expect(config.hub?.model.label).toBe('Qwen3.8 27B')
    expect(describeAi(config)).not.toContain('secret-hub-key')
    // Our AI can be at any provider in the list, e.g. OpenAI (the default)
    const openAi = createAiConfig({ ...withKey, AI_HUB_PROVIDER: 'openai', AI_HUB_MODEL: 'gpt-6-luna' }, local)
    expect(openAi.hub?.model).toMatchObject({ provider: 'openai', id: 'gpt-6-luna' })
    expect(describeAi(openAi)).toBe("AI: ours GPT-6 Luna (OpenAI), companies' own keys off.")
    if (config.hub?.model.tested === null) {
      expect(createAiConfig({ ...withKey, AI_ALLOW_UNTESTED_MODELS: false }, local).hub).toBeNull()
    }
  })

  test('wrong settings stop the server with a message that never repeats them', () => {
    // A model of another provider, and a provider without that model
    expect(() => createAiConfig({ ...env, AI_HUB_API_KEY: 'k', AI_HUB_MODEL: 'gpt-6.2-sol' }, local)).toThrow('AI_HUB_MODEL')
    expect(() => createAiConfig({ ...env, AI_HUB_API_KEY: 'k', AI_HUB_PROVIDER: 'openai' }, local)).toThrow('AI_HUB_PROVIDER')
    expect(() => createAiConfig({ ...env, AI_HUB_API_KEY: 'k', AI_HUB_PROVIDER: 'nowhere' }, local)).toThrow('AI_HUB_PROVIDER')
    const wrong = { ...env, AI_KEYS_SECRET: 'my-weak-secret' }
    expect(() => createAiConfig(wrong, local)).toThrow('AI_KEYS_SECRET must be 32 random bytes')
    expect(() => createAiConfig(wrong, local)).not.toThrow('my-weak-secret')
    expect(() =>
      createAiConfig({ ...env, AI_KEYS_SECRET: randomBytes(32).toString('base64'), AI_KEYS_SECRET_PREVIOUS: 'x' }, local),
    ).toThrow('AI_KEYS_SECRET_PREVIOUS')
  })
})
