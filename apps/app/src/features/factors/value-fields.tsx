import { useId, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Textarea } from '@hub/ui/components/textarea'
import { ENTRY_LIMITS } from '@hub/shared/emissions'
import { OWN_FACTOR_LIMITS, factorWarning } from '@hub/shared/factors'
import { perUnit } from './format'
import { invalidProps, toNumber, type ValueDraft, type ValueErrors } from './value-draft'

/*
  The fields of one own factor: value, year, reference and notes. Used by "New
  source" and by the Factors dialog. Unusual values get a warning, never a
  refusal: some real factors are unusual.
*/

/** A label, its field, and its error (connected for screen readers) */
export function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: ReactNode
  error?: string
  children: ReactNode
}) {
  return (
    <div className="grid grid-cols-1 content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

type Props = {
  draft: ValueDraft
  onChange: (draft: ValueDraft) => void
  errors: ValueErrors
  unit: string
  /** The built-in factor of the same unit and year, for the warning */
  builtIn: number | null
  /** Changing an existing value: its year stays */
  fixedYear?: boolean
  /** Something to compare with, shown under the value */
  comparison?: ReactNode
}

export function ValueFields({ draft, onChange, errors, unit, builtIn, fixedYear = false, comparison }: Props) {
  const id = useId()
  const set = (changes: Partial<ValueDraft>) => onChange({ ...draft, ...changes })
  const value = toNumber(draft.value)
  const warning = value !== null && value >= 0 ? factorWarning(value, unit, builtIn) : null
  const thisYear = new Date().getFullYear()
  const years = Array.from({ length: thisYear - ENTRY_LIMITS.firstYear + 1 }, (_, index) => thisYear - index)

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <Field id={`${id}-value`} label="Factor" error={errors.value}>
          <div className="flex h-10 items-center rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
            <input
              id={`${id}-value`}
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={draft.value}
              onChange={(event) => set({ value: event.target.value })}
              placeholder="0.00"
              className="min-w-0 flex-1 [appearance:textfield] rounded-l-lg bg-transparent px-3 text-base tabular-nums outline-none placeholder:text-muted-foreground md:text-sm [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              {...invalidProps(`${id}-value`, errors.value)}
            />
            <span className="max-w-[60%] shrink-0 truncate pr-3 text-sm text-muted-foreground">
              {unit ? perUnit(unit) : 'kg CO2e per unit'}
            </span>
          </div>
          {comparison}
        </Field>
        <Field id={`${id}-year`} label="From year">
          <Select value={draft.year} onValueChange={(year) => set({ year })} disabled={fixedYear}>
            <SelectTrigger id={`${id}-year`} className="w-full data-[size=default]:h-10">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {years.map((year) => (
                <SelectItem key={year} value={String(year)}>
                  {year}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      {warning ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
          {warning}
        </p>
      ) : null}
      <Field id={`${id}-reference`} label="Reference" error={errors.reference}>
        <Input
          id={`${id}-reference`}
          className="h-10"
          maxLength={OWN_FACTOR_LIMITS.referenceLength}
          value={draft.reference}
          onChange={(event) => set({ reference: event.target.value })}
          placeholder="e.g. Supplier certificate 2025"
          {...invalidProps(`${id}-reference`, errors.reference)}
        />
      </Field>
      <Field
        id={`${id}-notes`}
        label={
          <>
            Notes <span className="font-normal text-muted-foreground">(optional)</span>
          </>
        }
      >
        <Textarea
          id={`${id}-notes`}
          rows={2}
          className="max-h-40 resize-none"
          maxLength={OWN_FACTOR_LIMITS.notesLength}
          value={draft.notes}
          onChange={(event) => set({ notes: event.target.value })}
        />
      </Field>
    </>
  )
}
