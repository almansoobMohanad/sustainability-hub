import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { RotateCcw, Sparkles, X } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { toast } from '@hub/ui/components/sonner'
import { InfoTip } from '@/components/info-tip'
import { SummaryText } from '@/features/summaries/summary-text'
import { editedWhen } from '@/features/reports/time'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { reportKey, sectionRow, useAiDraft, type IfrsAiDraft, type IfrsReport } from './queries'

/*
  The AI parts of a section:
  - a new draft waiting beside the text: its paragraphs with the figures
    filled in, what each one used, the highlighted points to tick, and what
    the AI couldn't find. "Use this" replaces the text (only once every point
    is ticked); "Keep mine" drops the draft. Nothing changes until then.
  - a note on a text that came from AI: which model, who, when, and what was
    missing (worth answering), until someone hides it.
  - the greenhouse gas section's figures, and which of them changed since
    its text was drafted or approved.
*/

const AMBER_BOX =
  'rounded-xl bg-amber-50/60 p-4 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/30 dark:ring-amber-800'

export function WaitingDraft({
  companyId,
  report,
  sectionId,
  draft,
  hasText,
  beforeUse,
}: {
  companyId: string
  report: IfrsReport
  sectionId: string
  draft: IfrsAiDraft
  hasText: boolean
  /** Sends the text still waiting in the editor, so the draft replaces what was saved last */
  beforeUse: () => Promise<void>
}) {
  const queryClient = useQueryClient()
  const action = useAiDraft(companyId, report.year)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const unticked = draft.highlights.filter((highlight) => !ticked.has(highlight.key)).length

  function tick(key: string, checked: boolean) {
    setTicked((current) => {
      const next = new Set(current)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  async function use() {
    try {
      await beforeUse()
      const saved = queryClient.getQueryData<IfrsReport>(reportKey(companyId, report.year)) ?? report
      await action.mutateAsync({
        type: 'use',
        sectionId,
        textVersion: sectionRow(saved, sectionId).textVersion,
        confirmed: [...ticked],
      })
      toast.success('AI draft in use', { description: 'It is now the section text. Change what needs changing, then approve it.' })
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'section_changed') {
        toast.error('Someone changed the text meanwhile', { description: 'Read it again, then choose.' })
        void queryClient.invalidateQueries({ queryKey: reportKey(companyId, report.year), exact: true })
      } else {
        toast.error("Couldn't use the draft", { description: errorMessage(error) })
      }
    }
  }

  async function keep() {
    try {
      await action.mutateAsync({ type: 'decline', sectionId })
      toast.success(hasText ? 'Your text is unchanged' : 'AI draft dropped')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <section aria-label="New AI draft" className={`flex flex-col gap-4 ${AMBER_BOX}`}>
      <div className="flex flex-col gap-0.5">
        <h4 className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />
          {draft.revision ? 'Changed by AI' : 'New AI draft'}: choose before approving
        </h4>
        <p className="text-xs text-muted-foreground">
          {draftedLine(draft)}. {hasText ? 'Your text below stays until you choose "Use this".' : ''}
        </p>
      </div>
      <SummaryText text={{ ...draft, language: 'en' }} review={{ ticked, onTick: tick }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button className="rounded-full" disabled={unticked > 0 || action.isPending} onClick={() => void use()}>
          Use this
        </Button>
        <Button variant="outline" className="rounded-full bg-background" disabled={action.isPending} onClick={() => void keep()}>
          {hasText ? 'Keep mine' : 'Drop this draft'}
        </Button>
        {unticked > 0 ? (
          <span className="text-sm text-muted-foreground">
            Fix or tick {unticked === 1 ? 'the highlighted point' : `the ${unticked} highlighted points`} first.
          </span>
        ) : null}
      </div>
    </section>
  )
}

/** A text that came from AI: where from, and what the AI couldn't find (worth answering) */
export function DraftedNote({ companyId, year, sectionId, draft }: { companyId: string; year: number; sectionId: string; draft: IfrsAiDraft }) {
  const action = useAiDraft(companyId, year)
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl bg-muted/50 px-4 py-3 text-sm">
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="flex items-start gap-1.5">
          <Sparkles className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>
            The text started as an AI draft ({draftedLine(draft)}). Check it against your answers before approving.
          </span>
        </p>
        {draft.missing.length > 0 ? (
          <div className="pl-5.5">
            <p className="font-medium">The AI couldn&apos;t find</p>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-5 text-muted-foreground">
              {draft.missing.map((item, index) => (
                <li key={index} className="wrap-anywhere">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 rounded-full"
        aria-label="Hide this note"
        disabled={action.isPending}
        onClick={() =>
          void action.mutateAsync({ type: 'decline', sectionId }).catch((error: unknown) => toast.error(errorMessage(error)))
        }
      >
        <X aria-hidden />
      </Button>
    </div>
  )
}

function draftedLine(draft: IfrsAiDraft) {
  const who = draft.draftedBy ? ` by ${draft.draftedBy.name}` : ''
  return `${draft.model}${who}, ${editedWhen(draft.draftedAt)}`
}

/** The greenhouse gas section: the financial year's figures from verified entries */
export function EmissionFigures({ report, changed }: { report: IfrsReport; changed: string[] }) {
  const { facts, verified, pending } = report.figures
  return (
    <section aria-labelledby="ifrs-figures" className="flex flex-col gap-3">
      <div className="flex items-center gap-1.5">
        <h4 id="ifrs-figures" className="text-sm font-semibold">
          Figures from verified entries
        </h4>
        <InfoTip label="About these figures">
          Worked out from the verified entries of this financial year, by the month each entry is for. Scope 2 is
          location-based: grid electricity counted with the grid&apos;s average factor, even where an entry used your
          supplier&apos;s factor. The AI gets these figures and places them in the text; it never calculates.
        </InfoTip>
      </div>
      {changed.length > 0 ? (
        <p role="status" className={`flex items-start gap-2 text-sm text-amber-950 dark:text-amber-100 ${AMBER_BOX} px-4 py-3`}>
          <RotateCcw className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <span>
            Changed since the text was drafted or approved: {changed.join('; ')}. Check that the text still fits.
          </span>
        </p>
      ) : null}
      {verified === 0 ? (
        <p className="text-sm text-muted-foreground">No verified entries in this financial year yet.</p>
      ) : (
        <div className="overflow-hidden rounded-xl border">
          <dl className="divide-y text-sm">
            {facts.map((fact) => (
              <div key={fact.id} className="grid grid-cols-1 gap-x-4 px-3 py-2 sm:grid-cols-[1fr_auto]">
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd className="wrap-anywhere tabular-nums sm:max-w-72 sm:text-right">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {pending > 0 ? (
        <p className="text-sm text-amber-900 dark:text-amber-200">
          {pending === 1 ? '1 pending entry' : `${pending.toLocaleString('en-GB')} pending entries`} in this financial year{' '}
          {pending === 1 ? "isn't" : "aren't"} counted until verified.{' '}
          <Link to="/emissions" search={{ year: 'all', status: 'pending' }} className="font-medium underline underline-offset-4">
            Review them
          </Link>
        </p>
      ) : null}
    </section>
  )
}
