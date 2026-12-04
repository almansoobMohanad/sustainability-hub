import { useState, type FormEvent } from 'react'
import { CircleCheck } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Input } from '@hub/ui/components/input'
import { Textarea } from '@hub/ui/components/textarea'
import { cn } from '@hub/ui/lib/utils'
import { IFRS_LIMITS, isAnswered, parseIfrsAnswer, type IfrsAnswer, type IfrsQuestion as Question } from '@hub/shared/ifrs'
import { InfoTip } from '@/components/info-tip'

/*
  One IFRS question. The page owns the answers (so statuses follow every
  click); text fields keep what's being typed themselves and pass on only what
  @hub/shared/ifrs accepts, so nothing invalid is ever saved.

    line    one line            text    a written answer that grows
    choice  option rows         multi   checkboxes
    number  a number + its unit

  Every question that isn't `required` can be marked "Doesn't apply", with the
  reason the report gives.
*/

type Props = {
  question: Question
  /** "<section>.<question>" */
  answerKey: string
  answer: IfrsAnswer | undefined
  onChange: (key: string, answer: IfrsAnswer | null) => void
  onDiscard: (key: string) => void
  onBlur: () => void
}

/** Textareas grow with their text through CSS (field-sizing); older browsers get it from this */
const growsByItself = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')
function grow(event: FormEvent<HTMLTextAreaElement>) {
  if (growsByItself) return
  const textarea = event.currentTarget
  textarea.style.height = 'auto'
  textarea.style.height = `${textarea.scrollHeight + 2}px`
}

export function IfrsQuestion(props: Props) {
  const { question, answerKey, answer, onChange, onDiscard } = props
  const titleId = `q-${answerKey}`
  const notApplicable = answer !== undefined && 'notApplicable' in answer
  // "Doesn't apply" chosen, reason not typed yet: nothing to save, but show the reason field
  const [explaining, setExplaining] = useState(false)
  const showReason = notApplicable || explaining

  function answerInstead() {
    setExplaining(false)
    if (notApplicable) onChange(answerKey, null)
    else onDiscard(answerKey)
  }

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3 py-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-1.5">
          <h4 id={titleId} className="text-[0.9375rem] leading-snug font-medium">
            {question.label}
          </h4>
          {question.info || question.refs.length > 0 ? (
            <InfoTip label={`About: ${question.label}`} className="mt-px">
              {question.info ? <span className="block">{question.info}</span> : null}
              <span className="mt-1 block text-muted-foreground">Paragraphs: {question.refs.join(', ')}</span>
            </InfoTip>
          ) : null}
        </div>
        <span className="flex shrink-0 items-center gap-2 pt-0.5 text-xs text-muted-foreground">
          {question.optional ? 'Optional' : null}
          {isAnswered(answer) ? (
            <CircleCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-label="Answered" />
          ) : null}
        </span>
      </div>

      {showReason ? (
        <ReasonField {...props} />
      ) : (
        <AnswerField {...props} labelledBy={titleId} />
      )}

      {question.required ? null : showReason ? (
        <Button type="button" variant="link" size="sm" className="h-auto w-fit p-0 text-xs text-muted-foreground" onClick={answerInstead}>
          Answer it instead
        </Button>
      ) : (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto w-fit p-0 text-xs text-muted-foreground"
          onClick={() => {
            setExplaining(true)
            onDiscard(answerKey)
          }}
        >
          Doesn&apos;t apply to us
        </Button>
      )}
    </section>
  )
}

function ReasonField({ answerKey, question, answer, onChange, onDiscard, onBlur }: Props) {
  const [reason, setReason] = useState(answer && 'notApplicable' in answer ? answer.notApplicable : '')
  const id = `${answerKey}-reason`
  function update(next: string) {
    setReason(next)
    const parsed = parseIfrsAnswer(question, { notApplicable: next })
    if (parsed.ok) onChange(answerKey, parsed.answer)
    else onDiscard(answerKey)
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm text-muted-foreground">
        Why it doesn&apos;t apply
      </label>
      <Textarea
        id={id}
        value={reason}
        maxLength={IFRS_LIMITS.reasonLength}
        className="max-h-60 min-h-16 resize-none"
        autoFocus={reason === ''}
        onInput={grow}
        onChange={(event) => update(event.target.value)}
        onBlur={onBlur}
      />
    </div>
  )
}

const OPTION =
  'flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-2.5 text-sm leading-relaxed transition-colors hover:bg-muted/40 has-checked:border-emerald-600 has-checked:bg-emerald-50/60 has-focus-visible:ring-3 has-focus-visible:ring-ring/50 motion-reduce:transition-none dark:has-checked:border-emerald-400 dark:has-checked:bg-emerald-950/30'
const MARK = 'mt-0.5 size-4 shrink-0 accent-emerald-600 dark:accent-emerald-400'

function AnswerField(props: Props & { labelledBy: string }) {
  switch (props.question.kind) {
    case 'choice':
      return <ChoiceField {...props} />
    case 'multi':
      return <MultiField {...props} />
    case 'number':
      return <NumberField {...props} />
    default:
      return <TextField {...props} />
  }
}

const valueOf = (answer: IfrsAnswer | undefined) => (answer && 'value' in answer ? answer.value : undefined)

function ChoiceField({ question, answerKey, answer, labelledBy, onChange }: Props & { labelledBy: string }) {
  const value = valueOf(answer)
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-labelledby={labelledBy}>
      {question.options!.map((option) => (
        <label key={option.id} className={OPTION}>
          <input
            type="radio"
            name={answerKey}
            value={option.id}
            className={MARK}
            checked={value === option.id}
            onChange={() => onChange(answerKey, { value: option.id })}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {value !== undefined ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto w-fit p-0 text-xs text-muted-foreground"
          onClick={() => onChange(answerKey, null)}
        >
          Clear answer
        </Button>
      ) : null}
    </fieldset>
  )
}

function MultiField({ question, answerKey, answer, labelledBy, onChange }: Props & { labelledBy: string }) {
  const value = valueOf(answer)
  const chosen = Array.isArray(value) ? value : []
  function toggle(id: string, on: boolean) {
    const next = on ? [...chosen, id] : chosen.filter((item) => item !== id)
    const ordered = question.options!.map((option) => option.id).filter((option) => next.includes(option))
    onChange(answerKey, ordered.length > 0 ? { value: ordered } : null)
  }
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-labelledby={labelledBy}>
      <span className="text-xs text-muted-foreground">Choose all that apply.</span>
      <div className="grid gap-2 sm:grid-cols-2">
        {question.options!.map((option) => (
          <label key={option.id} className={cn(OPTION, 'py-2')}>
            <input
              type="checkbox"
              className={MARK}
              checked={chosen.includes(option.id)}
              onChange={(event) => toggle(option.id, event.target.checked)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function TextField({ question, answerKey, answer, labelledBy, onChange, onDiscard, onBlur }: Props & { labelledBy: string }) {
  const stored = valueOf(answer)
  const [text, setText] = useState(typeof stored === 'string' ? stored : '')
  const [error, setError] = useState<string | null>(null)
  const errorId = `${answerKey}-error`

  function update(next: string) {
    setText(next)
    if (next.trim() === '') {
      setError(null)
      if (answer !== undefined) onChange(answerKey, null)
      else onDiscard(answerKey)
      return
    }
    const parsed = parseIfrsAnswer(question, { value: next })
    if (!parsed.ok) {
      setError(parsed.message)
      onDiscard(answerKey)
      return
    }
    setError(null)
    onChange(answerKey, parsed.answer)
  }

  const common = {
    value: text,
    'aria-labelledby': labelledBy,
    'aria-invalid': Boolean(error),
    'aria-describedby': error ? errorId : undefined,
    onBlur,
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {question.kind === 'line' ? (
        <Input
          {...common}
          className="h-10 w-full sm:max-w-xl"
          autoComplete="off"
          maxLength={IFRS_LIMITS.lineLength + 1}
          onChange={(event) => update(event.target.value)}
        />
      ) : (
        <Textarea
          {...common}
          className="max-h-[28rem] min-h-20 resize-none"
          onInput={grow}
          onChange={(event) => update(event.target.value)}
        />
      )}
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function NumberField({ question, answerKey, answer, labelledBy, onChange, onDiscard, onBlur }: Props & { labelledBy: string }) {
  const stored = valueOf(answer)
  const [text, setText] = useState(typeof stored === 'number' ? String(stored) : '')
  const [error, setError] = useState<string | null>(null)
  const errorId = `${answerKey}-error`

  function update(next: string) {
    setText(next)
    const tidy = next.replace(/[\s,]/g, '')
    if (tidy === '') {
      setError(null)
      if (answer !== undefined) onChange(answerKey, null)
      else onDiscard(answerKey)
      return
    }
    const parsed = /^\d+(\.\d+)?$/.test(tidy)
      ? parseIfrsAnswer(question, { value: Number(tidy) })
      : ({ ok: false, message: 'Enter a number, 0 or more.' } as const)
    if (!parsed.ok) {
      setError(parsed.message)
      onDiscard(answerKey)
      return
    }
    setError(null)
    onChange(answerKey, parsed.answer)
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Input
          value={text}
          inputMode="decimal"
          autoComplete="off"
          className="h-10 w-full max-w-48 tabular-nums"
          aria-labelledby={labelledBy}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => update(event.target.value)}
          onBlur={onBlur}
        />
        {question.unit ? <span className="text-sm text-muted-foreground">{question.unit}</span> : null}
      </div>
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
