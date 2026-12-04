import { AiError, errorForStatus } from './types'

/** Answers are a few thousand tokens; anything far bigger is a fault, not an answer */
const MAX_RESPONSE_BYTES = 5_000_000
const MAX_ERROR_BYTES = 20_000

/**
 * Sends one JSON request to an AI provider and returns its JSON answer.
 * - Never follows a redirect: that could send the key to another address.
 * - Error texts are dropped unread (they can repeat the key or the data).
 *   `errorFor` is for a provider whose status isn't enough: it may look at the
 *   text to choose one of our codes, and must not keep any of it.
 */
export async function postJson(
  url: string,
  {
    headers,
    body,
    signal,
    errorFor,
  }: {
    headers: Record<string, string>
    body: unknown
    signal: AbortSignal
    errorFor?: (status: number, text: string) => AiError
  },
): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    // It may have reached the provider before the connection broke
    throw new AiError(signal.aborted ? 'timeout' : 'unavailable', 'unknown')
  }
  if (!response.ok) {
    // Too long or cut off: the status alone then decides
    if (errorFor) throw errorFor(response.status, await readText(response, MAX_ERROR_BYTES).catch(() => ''))
    await response.body?.cancel().catch(() => {})
    throw errorForStatus(response.status)
  }

  let text: string
  try {
    text = await readText(response, MAX_RESPONSE_BYTES)
  } catch (error) {
    if (error instanceof AiError) throw error
    throw new AiError(signal.aborted ? 'timeout' : 'unavailable', 'unknown')
  }
  try {
    const json: unknown = JSON.parse(text)
    if (isRecord(json)) return json
  } catch {
    // not JSON: handled below
  }
  throw new AiError('bad_answer', 'unknown')
}

async function readText(response: Response, maxBytes: number) {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > maxBytes) throw new AiError('bad_answer', 'unknown') // also stops the download
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Small helpers for reading answers whose shape we don't control

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const asRecord = (value: unknown) => (isRecord(value) ? value : {})
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** A token count, or null when the provider didn't send a sensible one */
export function asCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
