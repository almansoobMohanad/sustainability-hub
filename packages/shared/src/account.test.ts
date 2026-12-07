import { describe, expect, test } from 'vitest'
import { cleanPersonName, deviceFromUserAgent, deviceName } from './account'

describe('names', () => {
  test('trimmed, inner spaces made one', () => {
    expect(cleanPersonName('  Aisyah   Rahman ')).toBe('Aisyah Rahman')
    expect(cleanPersonName('Siti Nur Aisyah binti Abdul Rahman')).toBe('Siti Nur Aisyah binti Abdul Rahman')
  })

  test('refused: empty, too long, line breaks and other control characters, not text', () => {
    expect(cleanPersonName('   ')).toBeNull()
    expect(cleanPersonName('a'.repeat(101))).toBeNull()
    expect(cleanPersonName('a'.repeat(100))).toBe('a'.repeat(100))
    expect(cleanPersonName('Aisyah\nRahman')).toBeNull()
    expect(cleanPersonName('Aisyah\u0000')).toBeNull()
    expect(cleanPersonName(42)).toBeNull()
    expect(cleanPersonName(undefined)).toBeNull()
  })
})

describe('device names from user agents', () => {
  const cases: [string, string, boolean][] = [
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
      'Edge on Windows',
      false,
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
      'Chrome on Windows',
      false,
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15',
      'Safari on macOS',
      false,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1',
      'Safari on iOS',
      true,
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1',
      'Chrome on iOS',
      true,
    ],
    [
      'Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0 Mobile Safari/537.36',
      'Samsung Internet on Android',
      true,
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', 'Firefox on Linux', false],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 OPR/125.0',
      'Opera on Windows',
      false,
    ],
  ]
  test.each(cases)('%s', (userAgent, name, mobile) => {
    const device = deviceFromUserAgent(userAgent)
    expect(deviceName(device)).toBe(name)
    expect(device.mobile).toBe(mobile)
  })

  test('unknown or missing', () => {
    expect(deviceName(deviceFromUserAgent(null))).toBe('Unknown browser')
    expect(deviceName(deviceFromUserAgent('curl/8.10'))).toBe('Unknown browser')
    expect(deviceName(deviceFromUserAgent('Something (Windows NT 10.0)'))).toBe('A browser on Windows')
  })
})
