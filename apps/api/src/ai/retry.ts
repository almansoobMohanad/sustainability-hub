import { setTimeout as wait } from 'node:timers/promises'
import { AiError, type AiAnswer, type AiConnection, type AiRequest, type CallAi } from './types'

/** Before the second and the third try, in milliseconds */
const WAITS = [1_000, 3_000]

/**
 * Calls the provider, and tries again (at most twice) when it says it's
 * overloaded AND doesn't charge for that: then repeating is what providers
 * recommend, and only one request can ever cost something, which is what was
 * reserved. Anything that may have been charged is never repeated.
 *
 * All tries and waits together stay within the signal's time.
 */
export async function callWithRetries(
  call: CallAi,
  connection: AiConnection,
  request: AiRequest,
  signal: AbortSignal,
  waits: readonly number[] = WAITS,
): Promise<AiAnswer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call(connection, request, signal)
    } catch (error) {
      const canRepeat = error instanceof AiError && error.code === 'overloaded' && error.spent === 'nothing'
      if (!canRepeat || attempt >= waits.length || signal.aborted) throw error
      try {
        // A little random, so many requests that failed together don't all come back together
        await wait(waits[attempt] * (1 + Math.random() / 4), undefined, { signal })
      } catch {
        throw error // no time left: the overload is the reason, not our waiting
      }
    }
  }
}
