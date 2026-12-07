import { useId, type ReactNode } from 'react'
import { Plus, TriangleAlert, X } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Textarea } from '@hub/ui/components/textarea'
import { OWN_FACTOR_LIMITS, factorWarning } from '@hub/shared/factors'
import { perUnit } from './format'
import { invalidProps, nextRowYear, toNumber, yearRow, type ValueDraft, type ValueErrors, type YearRow } from './value-draft'

/*
  The fields of own factors: one or more years with a factor each ("Add
  another year": manager's feedback 2026-12-07, adding 2017 to 2021 one at a
  time was slow), then one reference and notes for all of them. Used by
  "Create own source" and by the Factors dialog. Unusual values get a warning,
  never a refusal: some real factors are unusual.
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
  /** The built-in factor of the same unit for a year, for the warning (none for own sources) */
  builtInFor?: (year: number) => number | null
  /** Something to say under a year's row, e.g. the built-in factor to compare with */
  rowNote?: (year: number) => ReactNode
  /** Changing an existing value: one row, its year stays */
  fixedYear?: boolean
}

export function ValueFields({ draft, onChange, errors, unit, builtInFor, rowNote, fixedYear = false }: Props) {
  const id = useId()
  const set = (changes: Partial<ValueDraft>) => onChange({ ...draft, ...changes })
  const setRow = (key: number, changes: Partial<YearRow>) =>
    set({ rows: draft.rows.map((row) => (row.key === key ? { ...row, ...changes } : row)) })
  const thisYear = new Date().getFullYear()
  const years = Array.from({ length: thisYear - OWN_FACTOR_LIMITS.firstYear + 1 }, (_, index) => thisYear - index)
  const next = fixedYear || draft.rows.length >= OWN_FACTOR_LIMITS.yearsAtOnce ? null : nextRowYear(draft.rows, thisYear)
  const many = draft.rows.length > 1

  return (
    <>
      <div className="grid grid-cols-1 gap-2" role="group" aria-label="Factors by year">
        {draft.rows.map((row, index) => {
          const rowId = `${id}-${row.key}`
          const error = errors.rows?.[row.key]
          const value = toNumber(row.value)
          const warning = value !== null && value >= 0 ? factorWarning(value, unit, builtInFor?.(Number(row.year)) ?? null) : null
          const note = rowNote?.(Number(row.year))
          // The first row's fields have visible labels; the others say which year they are
          const first = index === 0
          return (
            <div key={row.key} className="grid grid-cols-1 gap-2">
              {first ? (
                <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
                  <Label htmlFor={`${rowId}-year`}>Year</Label>
                  <Label htmlFor={`${rowId}-value`}>Factor</Label>
                </div>
              ) : null}
              <div className="flex items-center gap-2">
                <Select value={row.year} onValueChange={(year) => setRow(row.key, { year })} disabled={fixedYear}>
                  <SelectTrigger
                    id={`${rowId}-year`}
                    aria-label={first ? undefined : `Year (row ${index + 1})`}
                    className="w-28 shrink-0 data-[size=default]:h-10 sm:w-32"
                  >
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
                <div className="flex h-10 min-w-0 flex-1 items-center rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
                  <input
                    id={`${rowId}-value`}
                    aria-label={first ? undefined : `Factor for ${row.year}`}
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0"
                    value={row.value}
                    onChange={(event) => setRow(row.key, { value: event.target.value })}
                    placeholder="0.00"
                    className="min-w-0 flex-1 [appearance:textfield] rounded-l-lg bg-transparent px-3 text-base tabular-nums outline-none placeholder:text-muted-foreground md:text-sm [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    {...invalidProps(`${rowId}-value`, error)}
                  />
                  <span className="max-w-[55%] shrink-0 truncate pr-3 text-sm text-muted-foreground">
                    {unit ? perUnit(unit) : 'kg CO2e per unit'}
                  </span>
                </div>
                {many ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-9 shrink-0 text-muted-foreground"
                    aria-label={`Remove ${row.year}`}
                    onClick={() => set({ rows: draft.rows.filter((other) => other.key !== row.key) })}
                  >
                    <X aria-hidden />
                  </Button>
                ) : null}
              </div>
              {error ? (
                <p id={`${rowId}-value-error`} className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              {note}
              {warning ? (
                <p
                  role="status"
                  className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800"
                >
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
                  {many ? `${row.year}: ${warning}` : warning}
                </p>
              ) : null}
            </div>
          )
        })}
        {next !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-fit rounded-full px-3 text-muted-foreground"
            onClick={() => set({ rows: [...draft.rows, yearRow(next)] })}
          >
            <Plus aria-hidden />
            Add another year
          </Button>
        ) : null}
      </div>
      <Field id={`${id}-reference`} label="Reference" error={errors.reference}>
        <Input
          id={`${id}-reference`}
          className="h-10"
          maxLength={OWN_FACTOR_LIMITS.referenceLength}
          value={draft.reference}
          onChange={(event) => set({ reference: event.target.value })}
          placeholder={many ? 'e.g. Supplier report 2017-2021' : 'e.g. Supplier certificate 2025'}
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
