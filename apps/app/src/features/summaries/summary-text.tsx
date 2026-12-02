import { TriangleAlert } from 'lucide-react'
import { Checkbox } from '@hub/ui/components/checkbox'
import { cn } from '@hub/ui/lib/utils'
import { splitFigures } from '@hub/shared/summaries'
import { figureValues, highlightText } from './labels'
import type { Highlight, SummaryText as Text } from './queries'

/*
  A summary as people read it. Figures the app filled in look slightly
  different from the words. For reviewers: each paragraph's sources, and the
  highlighted points right under the paragraph they're about.
*/
export function SummaryText({
  text: { language, paragraphs, facts, missing, highlights },
  review,
}: {
  text: Text
  /** Reviewers also see sources and highlighted points; with `onTick` they can confirm them */
  review?: { ticked?: Set<string>; onTick?: (key: string, ticked: boolean) => void }
}) {
  const values = figureValues(facts)
  const byId = new Map(facts.map((fact) => [fact.id, fact]))
  const general = highlights.filter((highlight) => highlight.paragraph === null)

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {review && general.length > 0 ? <Highlights highlights={general} {...review} /> : null}
      {paragraphs.map((paragraph, index) => {
        const own = highlights.filter((highlight) => highlight.paragraph === index)
        const sources = paragraph.sources.flatMap((id) => byId.get(id) ?? [])
        return (
          <div
            key={index}
            className={cn('flex flex-col gap-2', review && own.length > 0 && 'border-l-2 border-amber-400 pl-3')}
          >
            {/* The text's language, so screen readers pronounce Malay as Malay */}
            <p lang={language} className="leading-relaxed whitespace-pre-line wrap-anywhere">
              {splitFigures(paragraph.text, values).map((part, position) =>
                part.kind === 'figure' ? (
                  <span
                    key={position}
                    // The negative margin takes back the padding: no gap before a full stop
                    className="-mx-0.5 rounded bg-emerald-50 box-decoration-clone px-0.5 py-0.5 font-medium tabular-nums dark:bg-emerald-950/50"
                  >
                    {part.value}
                  </span>
                ) : (
                  part.text
                ),
              )}
            </p>
            {review && own.length > 0 ? <Highlights highlights={own} {...review} /> : null}
            {review && sources.length > 0 ? (
              <details className="text-sm text-muted-foreground">
                <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  {sources.length === 1 ? '1 source' : `${sources.length} sources`}
                </summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {sources.map((fact) => (
                    <li key={fact.id} className="wrap-anywhere">
                      {fact.label}: <span className="text-foreground">{fact.value}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )
      })}
      {review && missing.length > 0 ? (
        <div className="text-sm">
          <p className="font-medium">The AI couldn&apos;t find</p>
          <ul lang={language} className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            {missing.map((item, index) => (
              <li key={index} className="wrap-anywhere">
                {item}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function Highlights({
  highlights,
  ticked,
  onTick,
}: {
  highlights: Highlight[]
  ticked?: Set<string>
  onTick?: (key: string, ticked: boolean) => void
}) {
  return (
    <ul className="flex flex-col gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
      {highlights.map((highlight) => (
        <li key={highlight.key} className="flex flex-col gap-1.5">
          <span className="flex items-start gap-2">
            <TriangleAlert
              className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
              strokeWidth={2.5}
              aria-hidden
            />
            <span className="min-w-0 wrap-anywhere">{highlightText(highlight)}</span>
          </span>
          {onTick ? (
            <label className="ml-6 flex w-fit cursor-pointer items-center gap-2 font-medium">
              <Checkbox
                checked={ticked?.has(highlight.key) ?? false}
                onCheckedChange={(checked) => onTick(highlight.key, checked === true)}
                // Each one needs its own name: several can be on the page
                aria-label={`I've checked this: ${highlightText(highlight)}`}
              />
              I&apos;ve checked this
            </label>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
