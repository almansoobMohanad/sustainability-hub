import { useId, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { cn } from '@hub/ui/lib/utils'
import { factorLabel, valueForYear, yearsCovered } from '@hub/shared/factors'
import { InfoTip } from '@/components/info-tip'
import { editedWhen } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { formatFactor, perUnit, unitLabel } from './format'
import {
  describeFactorEvent,
  factorHistoryQueryOptions,
  sourceFactorsQueryOptions,
  useRemoveOwnValue,
  useSetOwnValue,
  type OwnValue,
  type SourceFactors,
} from './own-factors'
import type { CompanySource } from './queries'
import { checkValue, emptyValue, splitValues, yearRow, type ValueDraft, type ValueErrors } from './value-draft'
import { Field, ValueFields } from './value-fields'

/*
  A source's factors: the company's own values (which years each one covers,
  its reference, who set it), the built-in values next to them, and the
  history. Admins and Managers set, change and remove own values; Members can
  read everything. Adding or changing one replaces the dialog's content with a
  short form (one dialog, no dialog in a dialog).
*/

type Props = {
  companyId: string
  source: CompanySource
  /** The year chosen on the page: a new value starts with it */
  year: number
  canManage: boolean
  onClose: () => void
}

export function FactorsDialog({ companyId, source, year, canManage, onClose }: Props) {
  const factors = useQuery(sourceFactorsQueryOptions(companyId, source.id))
  const [form, setForm] = useState<'new' | OwnValue | null>(null)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[88svh] flex-col gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">{source.name}</DialogTitle>
          <DialogDescription>
            {source.category}
            {source.own ? ' · your own source' : null}
          </DialogDescription>
        </DialogHeader>
        {factors.isPending ? (
          <div className="space-y-3" aria-label="Loading the factors">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : factors.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(factors.error)}
          </p>
        ) : form ? (
          <ValueForm
            companyId={companyId}
            data={factors.data}
            editing={form === 'new' ? null : form}
            unit={form === 'new' ? (source.defaultUnit ?? factors.data.units[0] ?? '') : form.unit}
            year={year}
            onDone={() => setForm(null)}
          />
        ) : (
          <div className="-mx-4 min-h-0 flex-1 space-y-6 overflow-y-auto px-4">
            <OwnValues
              companyId={companyId}
              data={factors.data}
              canManage={canManage}
              onAdd={() => setForm('new')}
              onEdit={setForm}
            />
            {factors.data.builtIn.length > 0 ? (
              <BuiltInValues data={factors.data} defaultUnit={source.defaultUnit} />
            ) : null}
            <FactorHistory companyId={companyId} sourceId={source.id} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function OwnValues({
  companyId,
  data,
  canManage,
  onAdd,
  onEdit,
}: {
  companyId: string
  data: SourceFactors
  canManage: boolean
  onAdd: () => void
  onEdit: (value: OwnValue) => void
}) {
  const { source, values } = data
  const remove = useRemoveOwnValue(companyId, source.id)
  const restore = useSetOwnValue(companyId, source.id)
  const manyUnits = new Set(values.map((value) => value.unit)).size > 1

  async function removeValue({ id, unit, year, kgCo2ePerUnit, reference, notes }: OwnValue) {
    try {
      await remove.mutateAsync(id)
      toast.success(`Removed the ${year} factor`, {
        description: 'Existing entries keep the factor they were calculated with.',
        action: {
          label: 'Undo',
          onClick: () =>
            void restore
              .mutateAsync({ unit, value: { year, kgCo2ePerUnit, reference, notes } })
              .then(() => toast.success(`The ${year} factor is back`))
              .catch((error: unknown) => toast.error(errorMessage(error))),
        },
      })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <section aria-labelledby="own-factors-heading">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <span className="flex items-center gap-1">
          <h3 id="own-factors-heading" className="text-sm font-semibold">
            Your own factors
          </h3>
          <InfoTip label="About your own factors">
            <span>
              {source.own
                ? 'Each factor is used for its own year. A year without one uses the latest earlier factor, or the earliest one.'
                : 'Each factor replaces the built-in one of its year. A year without either uses the closest earlier factor, own or built-in, or the earliest one.'}
            </span>
            <span>They are used for new entries. Existing entries keep the factor they were calculated with.</span>
          </InfoTip>
        </span>
        {canManage ? (
          <Button size="sm" variant="outline" className="rounded-full" onClick={onAdd}>
            <Plus aria-hidden />
            {values.length === 0 ? 'Set your own' : 'Add'}
          </Button>
        ) : null}
      </div>
      {values.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">None. The built-in factors are used.</p>
      ) : (
        <ul className="mt-2 divide-y rounded-xl border">
          {values.map((value) => (
            <li key={value.id} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium tabular-nums">{formatFactor(value.kgCo2ePerUnit)}</span>
                  <span className="text-muted-foreground">{perUnit(value.unit)}</span>
                </p>
                <p className="text-xs font-medium">
                  {yearsCovered(
                    value.year,
                    // Every other value of the unit, own and built-in: the closest year wins
                    [...values.filter((other) => other !== value), ...data.builtIn]
                      .filter((other) => other.unit === value.unit)
                      .map((other) => other.year),
                  )}
                </p>
                <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">{value.reference}</p>
                {value.notes ? (
                  <p className="text-xs whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{value.notes}</p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  Set by {value.updatedBy?.name ?? 'a former member'}, {editedWhen(value.updatedAt)}
                </p>
              </div>
              {canManage ? (
                <div className="flex shrink-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 text-muted-foreground"
                    aria-label={`Change the ${value.year} factor${manyUnits ? ` ${perUnit(value.unit)}` : ''}`}
                    onClick={() => onEdit(value)}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  {/* An own source always keeps one (there's nothing else to use) */}
                  {source.own && values.length === 1 ? null : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove the ${value.year} factor${manyUnits ? ` ${perUnit(value.unit)}` : ''}`}
                      disabled={remove.isPending}
                      onClick={() => void removeValue(value)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function BuiltInValues({ data, defaultUnit }: { data: SourceFactors; defaultUnit: string | null }) {
  const units = data.units
  const [unit, setUnit] = useState(defaultUnit && units.includes(defaultUnit) ? defaultUnit : units[0])
  const rows = data.builtIn.filter((value) => value.unit === unit)
  // An own factor replaces the built-in one of the SAME year (the closest year
  // wins, and own wins a tie): say which ones aren't used
  const own = data.values.filter((value) => value.unit === unit)
  const ownInUseFor = (year: number) => own.find((value) => value.year === year)
  return (
    <section aria-labelledby="built-in-heading">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id="built-in-heading" className="text-sm font-semibold">
          Built-in factors
        </h3>
        {units.length > 1 ? (
          <Select value={unit} onValueChange={setUnit}>
            <SelectTrigger aria-label="Unit of the built-in factors" size="sm" className="rounded-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {units.map((option) => (
                <SelectItem key={option} value={option}>
                  {unitLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>
      <ul className="mt-2 divide-y rounded-xl border text-sm">
        {rows.map((value) => {
          const replacedBy = ownInUseFor(value.year)
          return (
            <li key={value.year} className="flex items-baseline justify-between gap-3 px-4 py-2">
              <span className="min-w-0">
                <span className="text-muted-foreground">{factorLabel(value.origin, value.year)}</span>
                {replacedBy ? (
                  <span className="block text-xs text-muted-foreground">
                    Not used: you have your own {replacedBy.year} factor
                  </span>
                ) : null}
              </span>
              <span className={cn('text-right tabular-nums', replacedBy && 'text-muted-foreground line-through')}>
                {formatFactor(value.kgCo2ePerUnit)} <span className="text-muted-foreground">{perUnit(value.unit)}</span>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function FactorHistory({ companyId, sourceId }: { companyId: string; sourceId: string }) {
  const history = useInfiniteQuery(factorHistoryQueryOptions(companyId, sourceId))
  const items = history.data?.pages.flatMap((page) => page.items) ?? []
  // Most built-in sources never had a change: no empty section for them
  if (!history.isPending && !history.isError && items.length === 0) return null
  return (
    <section aria-labelledby="factor-history-heading">
      <h3 id="factor-history-heading" className="text-sm font-semibold">
        History
      </h3>
      {history.isPending ? (
        <Skeleton className="mt-2 h-12 w-full" />
      ) : history.isError ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {errorMessage(history.error)}
        </p>
      ) : (
        <ol className="mt-2 space-y-2 border-l pl-4 text-sm">
          {items.map((event) => (
            <li key={event.id}>
              <p className="[overflow-wrap:anywhere]">
                {event.actor?.name ?? 'A former member'} {describeFactorEvent(event)}
              </p>
              <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
                {editedWhen(event.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      )}
      {history.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          className="mt-3 rounded-full"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? 'Loading...' : 'Show older'}
        </Button>
      ) : null}
    </section>
  )
}

function ValueForm({
  companyId,
  data,
  editing,
  unit: initialUnit,
  year,
  onDone,
}: {
  companyId: string
  data: SourceFactors
  editing: OwnValue | null
  unit: string
  year: number
  onDone: () => void
}) {
  const id = useId()
  const save = useSetOwnValue(companyId, data.source.id)
  const [unit, setUnit] = useState(initialUnit)
  const [draft, setDraft] = useState<ValueDraft>(() =>
    editing
      ? { rows: [yearRow(editing.year, String(editing.kgCo2ePerUnit))], reference: editing.reference, notes: editing.notes ?? '' }
      : // The page can show a later year than this one (a library published early); a value can't be set for it
        emptyValue(Math.min(year, new Date().getFullYear())),
  )
  const [errors, setErrors] = useState<ValueErrors>({})
  const [failure, setFailure] = useState<string | null>(null)

  const builtInFor = (forYear: number) => valueForYear(data.builtIn.filter((value) => value.unit === unit), forYear)
  const ownFor = (forYear: number) => data.values.find((value) => value.unit === unit && value.year === forYear)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const checked = checkValue(draft)
    setErrors('errors' in checked ? checked.errors : {})
    setFailure(null)
    if ('errors' in checked) return
    try {
      const { changed, saved } = await save.mutateAsync({ unit, ...splitValues(checked.values) })
      if (changed) {
        const only = checked.values.length === 1 ? checked.values[0] : undefined
        toast.success(only ? `${only.year} factor saved` : `${saved} ${saved === 1 ? 'factor' : 'factors'} saved`, {
          description: 'Used for new entries. Existing entries keep the factor they were calculated with.',
        })
      }
      onDone()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="-mx-4 grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto px-4 pb-1">
        <span className="flex items-center gap-1">
          <h3 className="text-sm font-semibold">
            {editing ? `Change the ${editing.year} factor` : data.source.own ? 'Add factors' : 'Set your own factors'}
          </h3>
          {editing ? null : (
            <InfoTip label="How own factors are used">
              <span>
                Each factor is used for its own year
                {data.source.own
                  ? ', and for years without one when it is the closest earlier one (the earliest one also for older years).'
                  : ', instead of the built-in one. Years without either use the closest earlier factor, own or built-in.'}
              </span>
              <span>Add a row per year, e.g. 2017 to 2021 from one supplier report.</span>
            </InfoTip>
          )}
        </span>
        {data.units.length > 1 && !editing ? (
          <Field id={`${id}-unit`} label="Unit">
            <Select value={unit} onValueChange={setUnit}>
              <SelectTrigger id={`${id}-unit`} className="w-full data-[size=default]:h-10">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.units.map((option) => (
                  <SelectItem key={option} value={option}>
                    {unitLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <ValueFields
          draft={draft}
          onChange={setDraft}
          errors={errors}
          unit={unit}
          builtInFor={(forYear) => builtInFor(forYear)?.kgCo2ePerUnit ?? null}
          fixedYear={Boolean(editing)}
          rowNote={(forYear) => {
            const builtIn = builtInFor(forYear)
            const replaced = editing ? undefined : ownFor(forYear)
            if (!builtIn && !replaced) return null
            return (
              <p className="text-xs text-muted-foreground tabular-nums">
                {builtIn
                  ? `Built-in for ${forYear}: ${formatFactor(builtIn.kgCo2ePerUnit)} (${factorLabel(builtIn.origin, builtIn.year)})`
                  : null}
                {builtIn && replaced ? ' · ' : null}
                {replaced ? `Replaces your ${forYear} factor of ${formatFactor(replaced.kgCo2ePerUnit)}` : null}
              </p>
            )
          }}
        />
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="rounded-full" onClick={onDone}>
          Back
        </Button>
        <Button type="submit" className="rounded-full" disabled={save.isPending}>
          {save.isPending ? 'Saving...' : draft.rows.length > 1 ? `Save ${draft.rows.length} factors` : 'Save factor'}
        </Button>
      </DialogFooter>
    </form>
  )
}
