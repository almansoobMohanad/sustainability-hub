import { describe, expect, test } from 'vitest'
import { AI_PROVIDERS, AI_PROVIDER_NAMES, OWN_KEY_PROVIDERS, isOwnKeyProvider, parseApiKey, percentUsed } from './ai'

describe('providers', () => {
  test('every provider has a name, and own keys only use known providers', () => {
    expect(Object.keys(AI_PROVIDER_NAMES).sort()).toEqual([...AI_PROVIDERS].sort())
    for (const provider of OWN_KEY_PROVIDERS) expect(AI_PROVIDERS).toContain(provider)
  })

  test("our own account's host is not offered for company keys", () => {
    expect(isOwnKeyProvider('deepinfra')).toBe(false)
    expect(isOwnKeyProvider('openai')).toBe(true)
    expect(isOwnKeyProvider('https://example.com')).toBe(false)
  })
})

describe('parseApiKey', () => {
  test('removes spaces and line breaks around a pasted key', () => {
    expect(parseApiKey('  sk-test-1234567890abcdef\r\n')).toEqual({ ok: true, key: 'sk-test-1234567890abcdef' })
  })

  test.each([
    ['', 'Enter'],
    ['   ', 'Enter'],
    ['short', 'too short'],
    ['sk-test-1234567890 abcdef', 'spaces'],
    ['sk-test-1234567890\nX-Header: 1', 'spaces'],
    ['sk-test-1234567890abcdé', 'special'],
    ['k'.repeat(401), 'too long'],
  ])('refuses %j', (text, message) => {
    const result = parseApiKey(text)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.message).toContain(message)
  })
})

describe('percentUsed', () => {
  test.each([
    [0, 100, 0],
    [38, 100, 38],
    [0.001, 100, 1], // a little is never shown as nothing
    [99.9, 100, 99], // nearly all is never shown as all
    [100, 100, 100],
    [120, 100, 100],
    [0, 0, 100], // no allowance: nothing left
  ])('%d of %d is %d%%', (used, total, percent) => {
    expect(percentUsed(used, total)).toBe(percent)
  })
})
