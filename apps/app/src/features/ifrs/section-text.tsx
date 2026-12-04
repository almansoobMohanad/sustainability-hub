import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Check, LoaderCircle } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Textarea } from '@hub/ui/components/textarea'
import { IFRS_LIMITS, isStorableText } from '@hub/shared/ifrs'
import { errorMessage } from '@/lib/api'
import { TextConflict, saveSectionText, updateCachedReport, type IfrsSectionRow } from './queries'

/*
  A section's written text: what the report says for it. Saved by itself
  1.5 s after typing stops (or when the field loses focus, or the page is
  left), always on top of the version it started from. If someone else saved
  this section's text meanwhile, nothing is overwritten: the person sees the
  other text and chooses "Use their text" or "Keep mine".

  The parent gets `flushRef` to send what's waiting first (before approving
  or using an AI draft), and keys this by the AI draft, so a text the AI put
  in starts the editor afresh (own saves don't remount it).
*/

const DELAY_MS = 1500

type State =
  | { state: 'saved' }
  | { state: 'waiting' }
  | { state: 'saving' }
  | { state: 'failed'; message: string }
  | { state: 'conflict'; theirs: TextConflict['current'] }

const growsByItself = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
function grow(event: FormEvent<HTMLTextAreaElement>) {
  if (growsByItself) return
  const textarea = event.currentTarget
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight + 2}px`
}

export function SectionText({
  companyId,
  year,
  row,
  flushRef,
  actions,
}: {
  companyId: string
  year: number
  row: IfrsSectionRow
  flushRef: RefObject<(() => Promise<void>) | null>
  /** Buttons next to the label ("Draft with AI") */
  actions?: ReactNode
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState(row.text)
  const [status, setStatus] = useState<State>({ state: 'saved' })
  // What the server has (the version this draft builds on, and its text) and the draft, for timers and page leave
  const base = useRef({ text: row.text, textVersion: row.textVersion })
  const latest = useRef(row.text)
  const timer = useRef<number | undefined>(undefined)
  const running = useRef<Promise<void> | null>(null)

  const statusRef = useRef(status)
  useEffect(() => {
    statusRef.current = status
  }, [status])

  const tooLong = draft.length > IFRS_LIMITS.sectionTextLength
  const unstorable = !isStorableText(draft)
  const invalid = tooLong || unstorable

  // A save after the pause; through flushRef, which always holds the newest flush
  const schedule = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      void flushRef.current?.()
    }, DELAY_MS)
  }, [flushRef])

  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current)
    while (running.current) await running.current
    const text = latest.current
    if (text === base.current.text) return
    if (text.length > IFRS_LIMITS.sectionTextLength || !isStorableText(text)) return
    setStatus({ state: 'saving' })
    running.current = (async () => {
      try {
        const saved = (await saveSectionText(year, row.id, { text, textVersion: base.current.textVersion }))!
        base.current = { text, textVersion: saved.textVersion }
        updateCachedReport(queryClient, companyId, year, {
          updatedAt: saved.updatedAt,
          updatedBy: saved.updatedBy,
          sections: [
            {
              id: row.id,
              text,
              textVersion: saved.textVersion,
              version: saved.version,
              needsCheck: saved.needsCheck,
              updatedAt: saved.updatedAt,
              updatedBy: saved.updatedBy,
            },
          ],
        })
        setStatus(latest.current === text ? { state: 'saved' } : { state: 'waiting' })
      } catch (error) {
        setStatus(
          error instanceof TextConflict ? { state: 'conflict', theirs: error.current } : { state: 'failed', message: errorMessage(error) },
        )
      }
    })()
    try {
      await running.current
    } finally {
      running.current = null
    }
    if (latest.current !== base.current.text) schedule()
  }, [companyId, queryClient, row.id, schedule, year])

  useEffect(() => {
    flushRef.current = async () => {
      // A conflict waits for the person's choice; approving shouldn't skip it
      if (statusRef.current.state === 'conflict') throw new Error('Choose which text to keep first.')
      await flush()
    }
    return () => {
      flushRef.current = null
    }
  })

  // Leaving the section or the page: send what's waiting, finished by the browser
  useEffect(() => {
    const sendWaiting = () => {
      window.clearTimeout(timer.current)
      const text = latest.current
      if (text === base.current.text || statusRef.current.state === 'conflict') return
      if (text.length > IFRS_LIMITS.sectionTextLength || !isStorableText(text)) return
      void saveSectionText(year, row.id, { text, textVersion: base.current.textVersion }, { keepalive: true })
      updateCachedReport(queryClient, companyId, year, { sections: [{ id: row.id, text }] })
    }
    window.addEventListener('pagehide', sendWaiting)
    return () => {
      window.removeEventListener('pagehide', sendWaiting)
      sendWaiting()
    }
  }, [companyId, queryClient, row.id, year])

  function change(text: string) {
    setDraft(text)
    latest.current = text
    if (status.state === 'conflict') return // saved once they've chosen
    setStatus((current) => (current.state === 'saving' ? current : { state: 'waiting' }))
    schedule()
  }

  function takeTheirs(theirs: TextConflict['current']) {
    base.current = { text: theirs.text, textVersion: theirs.textVersion }
    latest.current = theirs.text
    setDraft(theirs.text)
    updateCachedReport(queryClient, companyId, year, { sections: [{ id: row.id, ...theirs }] })
    setStatus({ state: 'saved' })
  }

  function keepMine(theirs: TextConflict['current']) {
    // Save this draft on top of their version: a deliberate choice, so it replaces theirs
    base.current = { text: theirs.text, textVersion: theirs.textVersion }
    setStatus({ state: 'waiting' })
    void flush()
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <label htmlFor={`${id}-text`} className="text-sm font-semibold">
          Section text
        </label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TextStatus status={status} onRetry={() => void flush()} />
          {actions}
        </div>
      </div>
      <Textarea
        id={`${id}-text`}
        value={draft}
        placeholder="What the report says for this section, in your own words. Separate paragraphs with an empty line."
        className="max-h-[40rem] min-h-40 resize-none leading-relaxed"
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onInput={grow}
        onChange={(event) => change(event.target.value)}
        onBlur={() => void flush()}
      />
      {tooLong ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          Use at most {IFRS_LIMITS.sectionTextLength.toLocaleString('en-GB')} characters (now{' '}
          {draft.length.toLocaleString('en-GB')}). It isn&apos;t saved until then.
        </p>
      ) : unstorable ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          The text contains characters that can&apos;t be saved (often from copying). Retype the last part.
        </p>
      ) : null}

      {status.state === 'conflict' ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800"
        >
          <p className="font-medium">Someone else changed this text while you were writing.</p>
          <div className="flex flex-col gap-1">
            <span className="text-xs">Their text</span>
            <div className="max-h-48 overflow-y-auto rounded-lg bg-background/70 p-3 whitespace-pre-wrap text-foreground">
              {status.theirs.text || <span className="text-muted-foreground">(empty)</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="rounded-full bg-background" onClick={() => takeTheirs(status.theirs)}>
              Use their text
            </Button>
            <Button size="sm" className="rounded-full" onClick={() => keepMine(status.theirs)}>
              Keep mine
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function TextStatus({ status, onRetry }: { status: State; onRetry: () => void }) {
  if (status.state === 'failed') {
    return (
      <span role="alert" className="flex items-center gap-2 text-xs text-destructive">
        <AlertCircle className="size-3.5" aria-hidden />
        Couldn&apos;t save: {status.message}
        <Button variant="outline" size="sm" className="h-6 rounded-full px-2 text-xs" onClick={onRetry}>
          Retry
        </Button>
      </span>
    )
  }
  if (status.state === 'conflict') return null
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
      {status.state === 'saved' ? (
        <>
          <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
          Saved
        </>
      ) : (
        <>
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
          Saving...
        </>
      )}
    </span>
  )
}
