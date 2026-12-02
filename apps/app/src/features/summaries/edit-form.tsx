import { useId, useRef, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Textarea } from '@hub/ui/components/textarea'
import { toast } from '@hub/ui/components/sonner'
import { SUMMARY_LIMITS } from '@hub/shared/summaries'
import { errorMessage } from '@/lib/api'
import { useChangeSummary, type Paragraph, type Summary } from './queries'

/*
  Edits a summary, one box per paragraph. Figures stay placeholders ({{F1}}),
  so they always show the app's value; the list below says what each one is
  and adds it where the cursor is.
*/

/** `key` keeps a box's text and focus when another one is removed */
type Draft = Paragraph & { key: number }

export function EditForm({
  companyId,
  year,
  summary,
  onDone,
}: {
  companyId: string
  year: number
  summary: Summary
  onDone: () => void
}) {
  const id = useId()
  const save = useChangeSummary(companyId, year)
  // The text and the version it belongs to, as they were when editing started:
  // if someone else changes the summary meanwhile, saving is refused
  const [version] = useState(summary.version)
  const [paragraphs, setParagraphs] = useState<Draft[]>(() =>
    summary.paragraphs.map((paragraph, key) => ({ ...paragraph, key })),
  )
  const nextKey = useRef(summary.paragraphs.length)
  const boxes = useRef(new Map<number, HTMLTextAreaElement>())
  const lastFocused = useRef<number | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const figures = summary.facts.filter((fact) => fact.kind === 'figure')

  const setText = (key: number, text: string) =>
    setParagraphs((before) => before.map((paragraph) => (paragraph.key === key ? { ...paragraph, text } : paragraph)))

  function insert(figure: string) {
    const target = paragraphs.find((paragraph) => paragraph.key === lastFocused.current) ?? paragraphs.at(-1)
    const box = target && boxes.current.get(target.key)
    if (!target || !box) return
    const placeholder = `{{${figure}}}`
    const start = box.selectionStart
    setText(target.key, target.text.slice(0, start) + placeholder + target.text.slice(box.selectionEnd))
    // After React has put the new text in the box
    requestAnimationFrame(() => {
      box.focus()
      box.setSelectionRange(start + placeholder.length, start + placeholder.length)
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const written = paragraphs
      .map(({ text, sources }) => ({ text: text.trim(), sources }))
      .filter(({ text }) => text !== '')
    if (written.length === 0) {
      setFailure('Write at least one paragraph.')
      return
    }
    setFailure(null)
    try {
      await save.mutateAsync({ type: 'edit', version, paragraphs: written })
      toast.success('Summary saved', { description: 'It needs a review before Members see it.' })
      onDone()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex max-w-3xl min-w-0 flex-col gap-4">
      {paragraphs.map((paragraph, index) => (
        <div key={paragraph.key} className="flex items-start gap-2">
          <label htmlFor={`${id}-${paragraph.key}`} className="sr-only">
            Paragraph {index + 1}
          </label>
          <Textarea
            id={`${id}-${paragraph.key}`}
            ref={(box) => {
              if (box) boxes.current.set(paragraph.key, box)
              else boxes.current.delete(paragraph.key)
            }}
            lang={summary.language}
            value={paragraph.text}
            maxLength={SUMMARY_LIMITS.paragraphLength}
            onFocus={() => (lastFocused.current = paragraph.key)}
            onChange={(event) => setText(paragraph.key, event.target.value)}
            // Grows with its text where the browser can (field-sizing), otherwise it scrolls
            className="max-h-80 min-h-24 min-w-0 flex-1 resize-none leading-relaxed"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 rounded-full"
            aria-label={`Remove paragraph ${index + 1}`}
            disabled={paragraphs.length === 1}
            onClick={() => setParagraphs((before) => before.filter(({ key }) => key !== paragraph.key))}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit rounded-full"
        disabled={paragraphs.length >= SUMMARY_LIMITS.paragraphs}
        onClick={() => setParagraphs((before) => [...before, { key: nextKey.current++, text: '', sources: [] }])}
      >
        <Plus data-icon="inline-start" aria-hidden />
        Add paragraph
      </Button>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Figures (click one to add it to the text)</p>
        <ul className="flex flex-col divide-y rounded-xl border text-sm">
          {figures.map((fact) => (
            <li key={fact.id}>
              <button
                type="button"
                // Keeps the cursor in the text box
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insert(fact.id)}
                className="grid w-full grid-cols-[3.5rem_minmax(0,1fr)] items-baseline gap-x-3 px-3 py-1.5 text-left outline-none hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 sm:grid-cols-[3.5rem_minmax(0,1fr)_auto]"
              >
                <code className="text-xs text-muted-foreground">{`{{${fact.id}}}`}</code>
                <span>{fact.label}</span>
                <span className="col-start-2 font-medium tabular-nums sm:col-start-3">{fact.value}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="rounded-full" disabled={save.isPending}>
          {save.isPending ? 'Saving...' : 'Save'}
        </Button>
        <Button type="button" variant="outline" className="rounded-full" onClick={onDone} disabled={save.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
