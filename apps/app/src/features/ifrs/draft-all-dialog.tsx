import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, Clock, LoaderCircle, Sparkles } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { toast } from '@hub/ui/components/sonner'
import { AI_PROVIDER_NAMES, type AiProviderId } from '@hub/shared/ai'
import type { IfrsSection } from '@hub/shared/ifrs'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { runAiAction, sectionRow, setReport, type IfrsReport } from './queries'

/*
  "Draft empty sections with AI": the browser asks for one section after the
  other (each is an ordinary draft request, so the usual rules and limits
  apply), and shows how far it got. Closing the dialog or "Stop" stops after
  the section being written. Sections with text or a waiting draft are left
  alone; so are sections without an answer (nothing to write from).

  A failure of one draft (the AI broke a rule, or didn't answer) moves on to
  the next section; a refusal that would refuse every section (AI off, the
  allowance used up, too many requests) stops.
*/

type Step = { section: IfrsSection; state: 'waiting' | 'writing' | 'done' | 'review' | 'failed'; message?: string }

export function DraftAllDialog({
  companyId,
  report,
  provider,
  ready,
  unanswered,
  beforeStart,
  onClose,
}: {
  companyId: string
  report: IfrsReport
  provider: AiProviderId
  /** From sectionsToDraft (queries.ts): the empty sections it writes, and those with no answer yet (left out) */
  ready: IfrsSection[]
  unanswered: IfrsSection[]
  /** Sends the answers waiting in the autosave */
  beforeStart: () => Promise<void>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  // Both as they were when the dialog opened: drafting changes the report while it's open
  const [steps, setSteps] = useState<Step[]>(() => ready.map((section) => ({ section, state: 'waiting' })))
  const [leftOut] = useState(unanswered)
  const [running, setRunning] = useState(false)
  const [stopped, setStopped] = useState<string | null>(null)
  const stop = useRef(false)
  const started = steps.some((step) => step.state !== 'waiting')
  const finished = started && !running

  const update = (index: number, change: Partial<Step>) =>
    setSteps((current) => current.map((step, position) => (position === index ? { ...step, ...change } : step)))

  async function run() {
    stop.current = false
    setStopped(null)
    setRunning(true)
    try {
      await beforeStart()
      for (const [index, { section, state }] of steps.entries()) {
        if (stop.current) break
        if (state !== 'waiting') continue
        update(index, { state: 'writing' })
        try {
          const next = await runAiAction(report.year, { type: 'draft', sectionId: section.id })
          setReport(queryClient, companyId, next)
          const waiting = sectionRow(next, section.id).aiDraft?.waiting
          update(index, { state: waiting ? 'review' : 'done' })
        } catch (error) {
          update(index, { state: 'failed', message: errorMessage(error) })
          // These refuse every section alike: stop instead of asking again and again
          if (error instanceof ApiRequestError && error.status !== 502 && error.code !== 'draft_waiting') {
            setStopped(errorMessage(error))
            break
          }
        }
      }
    } catch (error) {
      setStopped(errorMessage(error))
    } finally {
      setRunning(false)
    }
  }

  function close() {
    stop.current = true
    if (started) {
      const done = steps.filter((step) => step.state === 'done' || step.state === 'review').length
      if (done > 0) toast.success(done === 1 ? '1 section drafted' : `${done} sections drafted`, { description: 'Check each one, then approve it.' })
    }
    onClose()
  }

  const name = AI_PROVIDER_NAMES[provider]
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="flex max-h-[92svh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Draft empty sections with AI</DialogTitle>
          <DialogDescription>
            {steps.length > 0
              ? `Each section's answers are sent to ${name}, one section at a time. You check and approve every text.`
              : leftOut.length > 0
                ? "None of the empty sections has an answer yet. The AI writes only from your answers, so answer a section's questions first."
                : 'Every section already has text or a new draft waiting to be checked.'}
          </DialogDescription>
        </DialogHeader>

        {steps.length > 0 ? (
          <ol className="-mx-4 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-4" aria-live="polite">
            {steps.map(({ section, state, message }) => (
              <li key={section.id} className="flex flex-col gap-0.5 rounded-lg px-2 py-1.5 text-sm">
                <span className="flex items-center gap-2">
                  <StepIcon state={state} />
                  <span className="min-w-0 flex-1">{section.title}</span>
                  <span className="text-xs text-muted-foreground">{STEP_LABEL[state]}</span>
                </span>
                {message ? <span className="pl-6 text-xs text-destructive">{message}</span> : null}
              </li>
            ))}
          </ol>
        ) : null}

        {steps.length > 0 && leftOut.length > 0 ? (
          <p className="text-sm text-muted-foreground">
            Left out until they have an answer: {leftOut.map((section) => section.title).join(', ')}.
          </p>
        ) : null}

        {stopped ? (
          <p role="alert" className="text-sm text-destructive">
            Stopped: {stopped}
          </p>
        ) : null}

        <DialogFooter>
          {running ? (
            <Button variant="outline" className="rounded-full" onClick={() => (stop.current = true)}>
              Stop after this section
            </Button>
          ) : (
            <>
              <Button variant="outline" className="rounded-full" onClick={close}>
                {finished ? 'Done' : 'Cancel'}
              </Button>
              {steps.some((step) => step.state === 'waiting') ? (
                <Button className="rounded-full" onClick={() => void run()}>
                  <Sparkles aria-hidden />
                  {started ? 'Continue' : `Draft ${steps.length === 1 ? '1 section' : `${steps.length} sections`}`}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const STEP_LABEL: Record<Step['state'], string> = {
  waiting: 'Not yet',
  writing: 'Writing...',
  done: 'Drafted',
  review: 'Draft to check',
  failed: 'Not drafted',
}

function StepIcon({ state }: { state: Step['state'] }) {
  if (state === 'writing') return <LoaderCircle className="size-4 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
  if (state === 'done') return <CircleCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />
  if (state === 'review') return <CircleAlert className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />
  if (state === 'failed') return <CircleAlert className="size-4 text-destructive" aria-hidden />
  return <Clock className="size-4 text-muted-foreground" aria-hidden />
}
