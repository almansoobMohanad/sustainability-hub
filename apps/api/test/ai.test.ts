import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { eq, sql } from '@hub/db'
import { aiEvents, aiGrants, aiKeys, aiPlatform, aiSettings, aiUsage } from '@hub/db/schema'
import type { AiConfig } from '../src/ai/config'
import { createKeyVault } from '../src/ai/key-vault'
import { costOf, findModel } from '../src/ai/models'
import { runAi } from '../src/ai/run'
import { AiError, type AiErrorCode, type CallAi } from '../src/ai/types'
import { MAX_KEY_TESTS_PER_HOUR, MAX_PER_HOUR, MAX_RUNNING } from '../src/ai/usage'
import {
  addMember,
  createCompany,
  createTestApi,
  signUp,
  useAiTablesAlone,
  type Person,
  type TestCompany,
} from './support/test-api'

/*
  AI settings, companies' own keys and the spending limits, with a fake
  provider: nothing here calls a real one. (How each provider is called:
  ai-providers.test.ts.)
*/

const provider = vi.fn<CallAi>()
const hubModel = findModel('deepinfra', 'Qwen/Qwen3.8-27B')!
const HUB_KEY = 'hub-key-that-nobody-may-see-1234'
const ai: AiConfig = {
  call: provider,
  hub: { model: hubModel, apiKey: HUB_KEY },
  vault: createKeyVault(randomBytes(32)),
  allowUntested: true,
}
useAiTablesAlone()
const api = createTestApi({ ai })
/** The same database on a server without any AI, and on one without untested models */
const apiWithoutAi = createTestApi()
const strictApi = createTestApi({ ai: { ...ai, allowUntested: false } })

const USAGE = { inputTokens: 1_000, outputTokens: 100 }
const MICRO = 1_000_000
const newKey = () => `sk-test-${randomBytes(16).toString('hex')}`

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  provider.mockReset()
  provider.mockImplementation(async () => ({ json: { ok: true }, usage: USAGE }))
  // Every test starts with an unused month and the default limits (see useAiTablesAlone)
  await api.db.execute(sql`update ai_usage set created_at = created_at - interval '2 months'`)
  await api.db.delete(aiPlatform).where(eq(aiPlatform.id, true))
})
afterEach(() => void vi.restoreAllMocks())

const newKeyBody = (apiKey = newKey()) => ({ provider: 'openai', model: 'gpt-6.2-sol', apiKey, agreed: true })

async function companyWithOwnKey(apiKey = newKey()) {
  const company = await createCompany(api, { template: false })
  const saved = await company.admin.put('/v1/ai/key', newKeyBody(apiKey))
  expect(saved.status, JSON.stringify(saved.body)).toBe(200)
  provider.mockClear()
  return company
}

/** @param allowance ours for this company; 'default' = none set, so ai_platform's default applies */
async function companyOnHub(allowance: number | 'default') {
  const company = await createCompany(api, { template: false })
  expect((await company.admin.patch('/v1/ai/settings', { mode: 'hub', agreed: true })).status).toBe(200)
  if (allowance !== 'default') await api.db.insert(aiGrants).values({ organizationId: company.id, monthlyAllowance: allowance })
  return company
}

const Answer = z.object({ ok: z.boolean() })
/** What a feature does: one small request */
const draft = (company: TestCompany, person: Person = company.admin, config: AiConfig = ai) =>
  runAi(
    { db: api.db, ai: config },
    {
      companyId: company.id,
      userId: person.id,
      feature: 'test_draft',
      system: 'Instructions',
      input: 'Facts',
      name: 'answer',
      schema: Answer,
      maxOutputTokens: 1_000,
    },
  )

const usageOf = (company: TestCompany) =>
  api.db
    .select()
    .from(aiUsage)
    .where(sql`${aiUsage.organizationId} = ${company.id} and ${aiUsage.feature} = 'test_draft'`)
    .orderBy(aiUsage.createdAt)

const code = (result: Awaited<ReturnType<typeof draft>>) => (result.ok ? 'ok' : result.failure.code)

/**
 * Starts requests at the same moment. The provider doesn't answer before every
 * request has been let through or refused: otherwise a quick answer gives the
 * unused part of its reservation back, and the next request rightly fits.
 */
async function allAtOnce(...companies: TestCompany[]) {
  let answer!: () => void
  const waiting = new Promise<void>((resolve) => (answer = resolve))
  provider.mockReset()
  provider.mockImplementation(async () => {
    await waiting
    return { json: { ok: true }, usage: USAGE }
  })
  let refused = 0
  const requests = companies.map(async (company) => {
    const result = await draft(company)
    if (!result.ok) refused++
    return result
  })
  await vi.waitFor(() => expect(provider.mock.calls.length + refused).toBe(companies.length), { timeout: 5_000 })
  answer()
  return (await Promise.all(requests)).map(code).sort()
}

/** What one draft() reserves at most */
async function reservedByOne() {
  const company = await companyOnHub(MICRO)
  expect(code(await draft(company))).toBe('ok')
  return (await usageOf(company))[0].reserved
}

describe('who may see and change the AI settings', () => {
  test('signed out: 401; Member: nothing; Manager: read only, without key details', async () => {
    const company = await companyWithOwnKey()
    const manager = await addMember(api, company, 'manager')
    const member = await addMember(api, company, 'member')
    provider.mockClear()

    expect((await api.app.request('http://localhost:5174/api/v1/ai/settings')).status).toBe(401)
    expect((await member.get('/v1/ai/settings')).status).toBe(403)

    const seen = await manager.get('/v1/ai/settings')
    expect(seen.status).toBe(200)
    expect(seen.body).toMatchObject({ mode: 'own', own: { key: { provider: 'openai', details: null } } })

    for (const person of [manager, member]) {
      expect((await person.patch('/v1/ai/settings', { mode: 'off' })).status).toBe(403)
      expect((await person.put('/v1/ai/key', newKeyBody())).status).toBe(403)
      expect((await person.post('/v1/ai/key/test')).status).toBe(403)
      expect((await person.delete('/v1/ai/key')).status).toBe(403)
    }
    expect(provider).not.toHaveBeenCalled()
    expect((await company.admin.get('/v1/ai/settings')).body.mode).toBe('own')
  })

  test("another company's Admin sees and changes only their own company", async () => {
    const company = await companyWithOwnKey()
    const other = await createCompany(api, { template: false })
    expect((await other.admin.get('/v1/ai/settings')).body).toMatchObject({
      mode: 'off',
      own: { key: null, model: null, usedUsd: 0 },
    })
    expect((await other.admin.delete('/v1/ai/key')).status).toBe(200)
    expect((await other.admin.post('/v1/ai/key/test')).body.error.code).toBe('ai_key_missing')
    expect((await company.admin.get('/v1/ai/settings')).body.own.key).not.toBeNull()
  })
})

describe('turning AI on and off', () => {
  test('a new company starts off, with the default allowance', async () => {
    const { admin } = await createCompany(api, { template: false })
    const { body } = await admin.get('/v1/ai/settings')
    expect(body).toMatchObject({
      mode: 'off',
      hub: { provider: 'deepinfra', paused: false, allowanceUsd: 0.1, usedUsd: 0 },
      own: { key: null, monthlyLimitUsd: null },
    })
    expect(new Date(body.resetsAt).getUTCDate()).toBe(1)
    expect(body.own.models.every((model: { provider: string }) => model.provider !== 'deepinfra')).toBe(true)
  })

  test('turning it on needs an agreement, which is recorded', async () => {
    const company = await createCompany(api, { template: false })
    for (const changes of [{ mode: 'hub' }, { mode: 'hub', agreed: false }]) {
      const refused = await company.admin.patch('/v1/ai/settings', changes)
      expect([refused.status, refused.body.error.code]).toEqual([400, 'agreement_needed'])
    }
    expect((await company.admin.patch('/v1/ai/settings', { mode: 'hub', agreed: true })).body.mode).toBe('hub')
    // Turning it off never needs one
    expect((await company.admin.patch('/v1/ai/settings', { mode: 'off' })).body.mode).toBe('off')

    const events = await api.db.select().from(aiEvents).where(eq(aiEvents.organizationId, company.id))
    expect(events.map(({ action, actorId, details }) => ({ action, actorId, details }))).toEqual([
      {
        action: 'mode_changed',
        actorId: company.admin.id,
        details: { from: 'off', to: 'hub', provider: 'deepinfra', agreement: 1 },
      },
      { action: 'mode_changed', actorId: company.admin.id, details: { from: 'hub', to: 'off' } },
    ])
  })

  test('own key without a key, unknown fields and wrong values are refused', async () => {
    const { admin } = await createCompany(api, { template: false })
    const own = await admin.patch('/v1/ai/settings', { mode: 'own', agreed: true })
    expect([own.status, own.body.error.code]).toEqual([409, 'ai_key_missing'])
    for (const changes of [
      { mode: 'deepinfra' },
      { baseUrl: 'http://169.254.169.254/' },
      { monthlyLimitUsd: 0 },
      { monthlyLimitUsd: -5 },
      { monthlyLimitUsd: 1001 },
      { monthlyLimitUsd: 1.005 },
    ]) {
      expect((await admin.patch('/v1/ai/settings', changes)).status, JSON.stringify(changes)).toBe(400)
    }
  })

  test('a server without AI offers nothing, and keeps working', async () => {
    const { admin } = await createCompany(apiWithoutAi, { template: false })
    expect((await admin.get('/v1/ai/settings')).body).toMatchObject({ mode: 'off', hub: null, own: null })
    expect((await admin.patch('/v1/ai/settings', { mode: 'hub', agreed: true })).status).toBe(409)
    expect((await admin.put('/v1/ai/key', newKeyBody())).body.error.code).toBe('own_keys_unavailable')
  })

  test('models nobody tested are only offered where that is allowed', async () => {
    const { admin } = await createCompany(strictApi, { template: false })
    const { body } = await admin.get('/v1/ai/settings')
    expect(body.own.models.filter((model: { tested: boolean }) => !model.tested)).toEqual([])
    if (findModel('openai', 'gpt-6.2-sol')!.tested === null) {
      expect((await admin.put('/v1/ai/key', newKeyBody())).body.error.code).toBe('model_not_offered')
      expect(provider).not.toHaveBeenCalled()
    }
  })
})

describe("a company's own key", () => {
  test('is tested, stored encrypted, and never shown again', async () => {
    const company = await createCompany(api, { template: false })
    const apiKey = newKey()
    const saved = await company.admin.put('/v1/ai/key', newKeyBody(`  ${apiKey}\n`))
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({
      mode: 'own',
      own: {
        model: 'gpt-6.2-sol',
        monthlyLimitUsd: 10,
        key: { provider: 'openai', details: { lastFour: apiKey.slice(-4), addedBy: company.admin.name } },
      },
    })
    expect(provider).toHaveBeenCalledOnce()
    expect(provider.mock.calls[0][0]).toEqual({ provider: 'openai', model: 'gpt-6.2-sol', apiKey })

    const read = await company.admin.get('/v1/ai/settings')
    const stored = await api.db.execute(sql`
      select (select json_agg(t) from ai_keys t) as keys, (select json_agg(t) from ai_settings t) as settings,
             (select json_agg(t) from ai_events t) as events, (select json_agg(t) from ai_usage t) as usage`)
    for (const text of [saved.body, read.body, stored.rows].map((value) => JSON.stringify(value))) {
      expect(text).not.toContain(apiKey)
      expect(text).not.toContain(HUB_KEY)
      expect(text).not.toContain(apiKey.slice(8, 24))
    }
    expect(JSON.stringify([saved.body, read.body])).not.toContain('encrypted')
  })

  test.each<[AiErrorCode, number, string]>([
    ['invalid_key', 400, 'ai_invalid_key'],
    ['no_credit', 400, 'ai_no_credit'],
    ['model_unavailable', 400, 'ai_model_unavailable'],
    ['rate_limited', 429, 'ai_rate_limited'],
    ['timeout', 502, 'ai_timeout'],
    ['invalid_request', 502, 'ai_invalid_request'],
    ['unavailable', 502, 'ai_unavailable'],
  ])('that fails its test (%s) is not saved', async (problem, status, errorCode) => {
    const company = await createCompany(api, { template: false })
    provider.mockRejectedValue(new AiError(problem, 'nothing'))
    const apiKey = newKey()
    const result = await company.admin.put('/v1/ai/key', newKeyBody(apiKey))
    expect([result.status, result.body.error.code]).toEqual([status, errorCode])
    expect(JSON.stringify(result.body)).not.toContain(apiKey)
    expect((await company.admin.get('/v1/ai/settings')).body).toMatchObject({ mode: 'off', own: { key: null } })
  })

  test("a slow or overloaded provider isn't blamed on the key, and people learn whether it's saved", async () => {
    const company = await createCompany(api, { template: false })
    const withKey = await companyWithOwnKey()
    provider.mockRejectedValue(new AiError('overloaded', 'unknown', 503))
    const unsaved = await company.admin.put('/v1/ai/key', newKeyBody())
    expect([unsaved.status, unsaved.body.error.code]).toEqual([502, 'ai_overloaded'])
    expect(unsaved.body.error.message).toContain("OpenAI says GPT-6.2 Sol is overloaded")
    expect(unsaved.body.error.message).toContain("hasn't been saved")

    provider.mockRejectedValue(new AiError('timeout', 'unknown'))
    const saved = await withKey.admin.post('/v1/ai/key/test')
    expect(saved.body.error.message).toContain("it's still saved")
    // A wrong key is the key's fault: no such comfort
    provider.mockRejectedValue(new AiError('invalid_key', 'nothing', 401))
    expect((await withKey.admin.post('/v1/ai/key/test')).body.error.message).not.toContain("doesn't mean")
  })

  test("a provider's error text never reaches people or the log", async () => {
    const company = await createCompany(api, { template: false })
    const logged = [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.mocked(console.warn)]
    const apiKey = newKey()
    provider.mockRejectedValue(new Error(`Incorrect API key provided: ${apiKey}`))
    const result = await company.admin.put('/v1/ai/key', newKeyBody(apiKey))
    expect(result.body.error.code).toBe('ai_unavailable')
    expect(JSON.stringify(result.body)).not.toContain(apiKey)
    expect(JSON.stringify(logged.flatMap((log) => log.mock.calls))).not.toContain(apiKey)
  })

  test('bad input never reaches the provider, and errors never repeat the key', async () => {
    const { admin } = await createCompany(api, { template: false })
    const secret = 'sk-secret part-with-a-space-1234567890'
    for (const body of [
      { ...newKeyBody(), agreed: false },
      { ...newKeyBody(), agreed: undefined },
      { ...newKeyBody(), provider: 'deepinfra', model: 'Qwen/Qwen3.8-27B' },
      { ...newKeyBody(), provider: 'https://evil.example' },
      { ...newKeyBody(), model: 'claude-opus-5-5' }, // another provider's model
      { ...newKeyBody(), model: 'gpt-unknown' },
      { ...newKeyBody(), baseUrl: 'http://localhost/' },
      newKeyBody('short'),
      newKeyBody(secret),
      newKeyBody('sk-1234567890123456\r\nX-Injected: yes'),
    ]) {
      const result = await admin.put('/v1/ai/key', body)
      expect(result.status, JSON.stringify(body)).toBe(400)
      expect(JSON.stringify(result.body)).not.toContain('sk-')
    }
    expect((await admin.put('/v1/ai/key', newKeyBody('k'.repeat(20_000)))).status).toBe(413)
    expect(provider).not.toHaveBeenCalled()
  })

  test('replacing it keeps the limit people chose, also "no limit"', async () => {
    const company = await companyWithOwnKey()
    expect((await company.admin.patch('/v1/ai/settings', { monthlyLimitUsd: null })).body.own.monthlyLimitUsd).toBeNull()
    const replaced = await company.admin.put('/v1/ai/key', {
      ...newKeyBody(),
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
    })
    expect(replaced.body.own).toMatchObject({
      monthlyLimitUsd: null,
      model: 'claude-sonnet-5-5',
      key: { provider: 'anthropic' },
    })
    expect(code(await draft(company))).toBe('ok')
    expect(provider.mock.lastCall![0]).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' })
  })

  test("the model must belong to the key's provider", async () => {
    const company = await companyWithOwnKey()
    const wrong = await company.admin.patch('/v1/ai/settings', { model: 'claude-opus-5-5' })
    expect([wrong.status, wrong.body.error.code]).toEqual([400, 'model_not_offered'])
  })

  test('testing the saved one again uses that key and changes nothing', async () => {
    const apiKey = newKey()
    const company = await companyWithOwnKey(apiKey)
    expect((await company.admin.post('/v1/ai/key/test')).status).toBe(204)
    expect(provider.mock.lastCall![0].apiKey).toBe(apiKey)
    provider.mockRejectedValue(new AiError('invalid_key', 'nothing'))
    expect((await company.admin.post('/v1/ai/key/test')).body.error.code).toBe('ai_invalid_key')
    expect((await company.admin.get('/v1/ai/settings')).body).toMatchObject({ mode: 'own', own: { key: {} } })
  })

  test('removing it turns AI off: it never switches to our AI by itself', async () => {
    const company = await companyWithOwnKey()
    await api.db.insert(aiGrants).values({ organizationId: company.id, monthlyAllowance: MICRO })
    const removed = await company.admin.delete('/v1/ai/key')
    expect(removed.body).toMatchObject({ mode: 'off', own: { key: null, model: null } })
    expect(await api.db.select().from(aiKeys).where(eq(aiKeys.organizationId, company.id))).toEqual([])
    expect(code(await draft(company))).toBe('ai_off')
    expect(provider).not.toHaveBeenCalled()
  })

  test('a failing own key never falls back to our AI', async () => {
    const company = await companyWithOwnKey()
    await api.db.insert(aiGrants).values({ organizationId: company.id, monthlyAllowance: MICRO })
    provider.mockRejectedValue(new AiError('no_credit', 'nothing'))
    expect(code(await draft(company))).toBe('ai_no_credit')
    expect(provider).toHaveBeenCalledOnce()
    expect(provider.mock.calls[0][0].provider).toBe('openai')
  })

  test("an encrypted key copied into another company's row can't be used there", async () => {
    const [victim, thief] = [await companyWithOwnKey(), await companyWithOwnKey()]
    const [{ encryptedKey }] = await api.db.select().from(aiKeys).where(eq(aiKeys.organizationId, victim.id))
    await api.db.update(aiKeys).set({ encryptedKey }).where(eq(aiKeys.organizationId, thief.id))
    expect(code(await draft(thief))).toBe('ai_key_unreadable')
    expect((await thief.admin.post('/v1/ai/key/test')).body.error.code).toBe('ai_key_unreadable')
    expect(provider).not.toHaveBeenCalled()
    expect(code(await draft(victim))).toBe('ok')
  })

  test('one person can only test a few keys an hour, whichever company they use', async () => {
    const admin = await signUp(api, 'Key Tester')
    provider.mockRejectedValue(new AiError('invalid_key', 'nothing'))
    await createCompany(api, { admin, template: false })
    for (let attempt = 0; attempt < MAX_KEY_TESTS_PER_HOUR; attempt++) {
      expect((await admin.put('/v1/ai/key', newKeyBody())).body.error.code).toBe('ai_invalid_key')
    }
    await createCompany(api, { admin, template: false })
    const refused = await admin.put('/v1/ai/key', newKeyBody())
    expect([refused.status, refused.body.error.code]).toEqual([429, 'ai_too_many_key_tests'])
    expect(provider).toHaveBeenCalledTimes(MAX_KEY_TESTS_PER_HOUR)
  })
})

describe('spending', () => {
  test('a request is charged what it used, not what was reserved', async () => {
    const company = await companyOnHub(MICRO)
    expect(await draft(company)).toMatchObject({ ok: true, data: { ok: true }, kind: 'hub' })
    expect(provider.mock.calls[0][0]).toEqual({ provider: 'deepinfra', model: hubModel.id, apiKey: HUB_KEY })
    const [row] = await usageOf(company)
    const cost = costOf(hubModel, USAGE)
    expect(row).toMatchObject({ status: 'done', connection: 'hub', cost, charged: cost, ...USAGE, error: null })
    expect(row.reserved).toBeGreaterThan(cost)
    expect((await company.admin.get('/v1/ai/settings')).body.hub).toMatchObject({
      allowanceUsd: 1,
      usedUsd: cost / MICRO,
    })
  })

  test('a company we set to 0 gets no AI from us, whatever the default', async () => {
    const company = await companyOnHub(0)
    expect(code(await draft(company))).toBe('ai_no_allowance')
    expect((await company.admin.get('/v1/ai/settings')).body.hub.allowanceUsd).toBe(0)
    expect(provider).not.toHaveBeenCalled()
  })

  test("a company we set nothing for gets the platform's default allowance", async () => {
    const company = await companyOnHub('default')
    expect(code(await draft(company))).toBe('ok')
    expect((await company.admin.get('/v1/ai/settings')).body.hub.allowanceUsd).toBe(0.1)

    // Changed for everyone at once: to nothing, then to less than one request reserves
    await api.db.insert(aiPlatform).values({ defaultAllowance: 0 })
    expect(code(await draft(company))).toBe('ai_no_allowance')
    const [{ cost, reserved }] = await usageOf(company)
    await api.db.update(aiPlatform).set({ defaultAllowance: cost + Math.floor(reserved / 2) })
    expect(code(await draft(company))).toBe('ai_allowance_used')
    expect(provider).toHaveBeenCalledOnce()

    // Our own allowance for a company wins over the default
    await api.db.insert(aiGrants).values({ organizationId: company.id, monthlyAllowance: MICRO })
    expect(code(await draft(company))).toBe('ok')
    expect((await company.admin.get('/v1/ai/settings')).body.hub.allowanceUsd).toBe(1)
  })

  test('two requests at the same moment never use the same allowance', async () => {
    const one = await reservedByOne()
    const company = await companyOnHub(Math.floor(one * 1.5)) // enough for one, not for two
    expect(await allAtOnce(company, company)).toEqual(['ai_allowance_used', 'ok'])
    expect(provider).toHaveBeenCalledOnce()
  })

  test("two requests at the same moment never go over the limit of a company's own key", async () => {
    // Only the company's lock protects this one (our AI also takes the platform's)
    const company = await companyWithOwnKey()
    await draft(company)
    const [{ reserved }] = await usageOf(company)
    await api.db.execute(sql`update ai_usage set created_at = created_at - interval '2 months'`)
    const ownMonthlyLimit = Math.floor(reserved * 1.5)
    await api.db.update(aiSettings).set({ ownMonthlyLimit }).where(eq(aiSettings.organizationId, company.id))
    expect(await allAtOnce(company, company)).toEqual(['ai_limit_reached', 'ok'])
    expect(provider).toHaveBeenCalledOnce()
  })

  test("two companies at the same moment never use the same part of everyone's budget", async () => {
    const one = await reservedByOne()
    const [first, second] = [await companyOnHub(MICRO), await companyOnHub(MICRO)]
    await api.db.execute(sql`update ai_usage set created_at = created_at - interval '2 months'`)
    await api.db.insert(aiPlatform).values({ monthlyLimit: Math.floor(one * 1.5) })
    expect(await allAtOnce(first, second)).toEqual(['ai_paused', 'ok'])
    expect(provider).toHaveBeenCalledOnce()
  })

  test('the off switch works at once, for our AI only', async () => {
    const [hub, own] = [await companyOnHub(MICRO), await companyWithOwnKey()]
    await api.db.insert(aiPlatform).values({ enabled: false })
    expect(code(await draft(hub))).toBe('ai_paused')
    expect((await hub.admin.get('/v1/ai/settings')).body.hub.paused).toBe(true)
    expect(code(await draft(own))).toBe('ok')
  })

  test("when our AI fails, the company isn't charged but our budget counts it", async () => {
    const company = await companyOnHub(MICRO)
    provider.mockRejectedValueOnce(new AiError('cut_off', USAGE)) // the tokens are known
    provider.mockRejectedValueOnce(new AiError('timeout', 'unknown')) // the most it could cost
    provider.mockRejectedValueOnce(new AiError('rate_limited', 'nothing'))
    expect(code(await draft(company))).toBe('ai_cut_off')
    expect(code(await draft(company))).toBe('ai_timeout')
    expect(code(await draft(company))).toBe('ai_rate_limited')
    const rows = await usageOf(company)
    expect(rows.map(({ status, error, cost, charged }) => ({ status, error, cost, charged }))).toEqual([
      { status: 'failed', error: 'cut_off', cost: costOf(hubModel, USAGE), charged: 0 },
      { status: 'failed', error: 'timeout', cost: rows[1].reserved, charged: 0 },
      { status: 'failed', error: 'rate_limited', cost: 0, charged: 0 },
    ])
    expect((await company.admin.get('/v1/ai/settings')).body.hub.usedUsd).toBe(0)
  })

  test('an overload that costs nothing is repeated, as one request with one charge', async () => {
    const company = await companyWithOwnKey()
    provider.mockRejectedValueOnce(new AiError('overloaded', 'nothing', 503))
    expect(code(await draft(company))).toBe('ok')
    expect(provider).toHaveBeenCalledTimes(2)
    const model = findModel('openai', 'gpt-6.2-sol')!
    expect(await usageOf(company)).toMatchObject([{ status: 'done', error: null, charged: costOf(model, USAGE) }])
  })

  test("the provider's HTTP status is recorded with our code", async () => {
    const company = await companyWithOwnKey()
    provider.mockRejectedValue(new AiError('overloaded', 'unknown', 503))
    expect(code(await draft(company))).toBe('ai_overloaded')
    expect(await usageOf(company)).toMatchObject([{ status: 'failed', error: 'overloaded:503' }])
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('overloaded, HTTP 503')
  })

  test("with an own key, a failure counts what it may have cost, towards that company's limit", async () => {
    const company = await companyWithOwnKey()
    provider.mockRejectedValueOnce(new AiError('timeout', 'unknown'))
    await draft(company)
    const [row] = await usageOf(company)
    expect(row.charged).toBe(row.reserved)

    await api.db.update(aiSettings).set({ ownMonthlyLimit: row.reserved }).where(eq(aiSettings.organizationId, company.id))
    provider.mockClear()
    expect(code(await draft(company))).toBe('ai_limit_reached')
    expect(provider).not.toHaveBeenCalled()
    // A full month must not stop an Admin replacing the key
    expect((await company.admin.put('/v1/ai/key', newKeyBody())).status).toBe(200)
    expect((await company.admin.patch('/v1/ai/settings', { monthlyLimitUsd: null })).status).toBe(200)
    expect(code(await draft(company))).toBe('ok')
  })

  test('an answer in the wrong shape is refused, but its cost is counted', async () => {
    const company = await companyOnHub(MICRO)
    provider.mockResolvedValue({ json: { ok: 'yes', extra: '<script>' }, usage: USAGE })
    expect(code(await draft(company))).toBe('ai_bad_answer')
    expect(await usageOf(company)).toMatchObject([{ status: 'failed', error: 'bad_answer', cost: costOf(hubModel, USAGE) }])
  })

  test('last month does not count, and a request the server lost stops blocking', async () => {
    const one = await reservedByOne()
    const company = await companyOnHub(Math.floor(one * 1.5))
    const row = { organizationId: company.id, connection: 'hub', provider: 'deepinfra', model: hubModel.id, feature: 'old', reserved: one }
    await api.db.insert(aiUsage).values([
      { ...row, status: 'done', cost: MICRO, charged: MICRO, createdAt: sql`date_trunc('month', now(), 'UTC') - interval '1 second'` },
      // Never finished (the server stopped): more than 10 minutes ago, and still counted in everyone's budget
      ...Array.from({ length: MAX_RUNNING }, () => ({ ...row, createdAt: sql`now() - interval '11 minutes'` })),
    ])
    expect(code(await draft(company))).toBe('ok')
  })

  test('a company can only run a few requests at once, and so many an hour', async () => {
    const company = await companyOnHub(MICRO)
    let finish!: () => void
    const waiting = new Promise<void>((resolve) => (finish = resolve))
    provider.mockImplementation(async () => {
      await waiting
      return { json: { ok: true }, usage: USAGE }
    })
    const running = Array.from({ length: MAX_RUNNING }, () => draft(company))
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(MAX_RUNNING))
    expect(code(await draft(company))).toBe('ai_busy')
    finish()
    expect((await Promise.all(running)).map(code)).toEqual(Array(MAX_RUNNING).fill('ok'))

    await api.db.insert(aiUsage).values(
      Array.from({ length: MAX_PER_HOUR - MAX_RUNNING }, () => ({
        organizationId: company.id,
        connection: 'hub',
        provider: 'deepinfra',
        model: hubModel.id,
        feature: 'filler',
        status: 'failed',
        reserved: 1,
      })),
    )
    expect(code(await draft(company))).toBe('ai_too_many_requests')
  })

  test('settings changed a moment before are the ones used', async () => {
    const company = await companyOnHub(MICRO)
    await company.admin.patch('/v1/ai/settings', { mode: 'off' })
    expect(code(await draft(company))).toBe('ai_off')
    expect(provider).not.toHaveBeenCalled()
  })

  test("deleting a company deletes its key, but what it cost us still counts", async () => {
    const company = await companyOnHub(MICRO)
    await draft(company)
    const [{ id, cost }] = await usageOf(company)
    const withKey = await companyWithOwnKey()
    for (const { admin, id: organizationId } of [company, withKey]) {
      const deleted = await admin.post('/auth/organization/delete', { organizationId })
      expect(deleted.status, JSON.stringify(deleted.body)).toBe(200)
    }
    const [kept] = await api.db.select().from(aiUsage).where(eq(aiUsage.id, id))
    expect(kept).toMatchObject({ organizationId: null, cost })
    expect(await api.db.select().from(aiKeys).where(eq(aiKeys.organizationId, withKey.id))).toEqual([])
    expect(await api.db.select().from(aiEvents).where(eq(aiEvents.organizationId, withKey.id))).toEqual([])
  })

  test('far too much text is refused before anything is sent', async () => {
    const company = await companyOnHub(MICRO)
    const result = await runAi(
      { db: api.db, ai },
      {
        companyId: company.id,
        userId: company.admin.id,
        feature: 'test_draft',
        system: '',
        input: 'x'.repeat(300_000),
        name: 'answer',
        schema: Answer,
        maxOutputTokens: 100,
      },
    )
    expect(code(result)).toBe('ai_too_long')
    expect(provider).not.toHaveBeenCalled()
    expect(await usageOf(company)).toEqual([])
  })
})
