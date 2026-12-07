/*
  The person's own account (the Account page and its API): the name rule, and
  a readable device name from a session's browser "user agent".
*/

export const NAME_LIMITS = { min: 1, max: 100 } as const

/**
 * A person's name as stored: trimmed, inner runs of spaces made one, no
 * control characters (line breaks would break emails and history lines).
 * null = not acceptable.
 */
export function cleanPersonName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex -- deliberately matching control characters
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return null
  const name = value.trim().replace(/\s+/g, ' ')
  if (name.length < NAME_LIMITS.min || name.length > NAME_LIMITS.max) return null
  return name
}

export type Device = {
  /** "Edge", "Chrome", ... or null when unknown */
  browser: string | null
  /** "Windows", "macOS", "iOS", ... or null when unknown */
  os: string | null
  /** A phone or tablet (for the icon) */
  mobile: boolean
}

/**
 * Which browser and system a session was started from, read from its user
 * agent. Only for people to recognise their own devices: user agents can be
 * anything, so this is never used for security decisions. The order matters
 * (Edge and Opera also say "Chrome"; Chrome also says "Safari").
 */
export function deviceFromUserAgent(userAgent: string | null | undefined): Device {
  const ua = userAgent ?? ''
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Version\/[\d.]+.*Safari\//.test(ua)
              ? 'Safari'
              : null
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPod/.test(ua)
      ? 'iOS'
      : /iPad/.test(ua)
        ? 'iPadOS'
        : /Android/.test(ua)
          ? 'Android'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Mac OS X|Macintosh/.test(ua)
              ? 'macOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : null
  return { browser, os, mobile: /Mobi|iPhone|iPad|iPod|Android/.test(ua) }
}

/** "Edge on Windows", "Safari on iOS", "Unknown browser" */
export function deviceName(device: Device) {
  if (device.browser && device.os) return `${device.browser} on ${device.os}`
  if (device.browser) return device.browser
  if (device.os) return `A browser on ${device.os}`
  return 'Unknown browser'
}
