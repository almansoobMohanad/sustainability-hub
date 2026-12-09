import { useId, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { METRIC_LIMITS, METRIC_SUGGESTIONS, metricProblem, metricValueProblem } from '@hub/shared/targets'
import { errorMessage } from '@/lib/api'
import { useDeleteMetric, useMetricValues, useSaveMetric, type Metric } from './queries'

/*
  Business metrics: what intensity targets divide the emissions by (revenue,
  tonnes produced, floor area...), with one value per calendar year. Admins and
  Managers keep them here. A metric's base year value is also asked for in the
  target form, so a first intensity target needs no visit here.

  Mounted only while open.
*/

const NEW = 'new'
const numberText = (value: number) => String(Math.round(value * 1e6) / 1e6)

export function MetricsDialog({
  companyId,
  metrics,
  thisYear,
  firstYear,
  initialMetricId,
  onClose,
}: {
  companyId: string
  metrics: Metric[]
  thisYear: number
  /** The earliest year to offer (the earliest base year of the company's targets, or 5 years back) */
  firstYear: number
  initialMetricId?: string
  onClose: () => void
}) {
  const id = useId()
  const [chosen, setChosen] = useState<string>(initialMetricId ?? metrics[0]?.id ?? NEW)
  const metric = metrics.find((item) => item.id === chosen)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>Business metrics</DialogTitle>
            <DialogDescription>
              What intensity targets divide the emissions by, such as revenue or tonnes produced, with one figure per calendar year.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-2">
            <Label htmlFor={`${id}-metric`}>Metric</Label>
            <Select value={chosen} onValueChange={setChosen}>
              <SelectTrigger id={`${id}-metric`} className="h-10 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {metrics.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name} ({item.unit})
                  </SelectItem>
                ))}
                {metrics.length < METRIC_LIMITS.perCompany ? <SelectItem value={NEW}>New business metric...</SelectItem> : null}
              </SelectContent>
            </Select>
          </div>

          {metric ? (
            // Keyed: another metric starts with its own values
            <MetricEditor key={metric.id} companyId={companyId} metric={metric} thisYear={thisYear} firstYear={firstYear} onDeleted={() => setChosen(metrics.find((item) => item.id !== metric.id)?.id ?? NEW)} />
          ) : (
            <NewMetric companyId={companyId} onCreated={setChosen} />
          )}

          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function NewMetric({ companyId, onCreated }: { companyId: string; onCreated: (id: string) => void }) {
  const id = useId()
  const [draft, setDraft] = useState({ name: '', unit: '' })
  const [error, setError] = useState<string | null>(null)
  const save = useSaveMetric(companyId)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const input = { name: draft.name.trim(), unit: draft.unit.trim() }
    const problem = metricProblem(input)
    if (problem) {
      setError(problem.message)
      return
    }
    setError(null)
    try {
      const created = await save.mutateAsync(input)
      toast.success(`Added ${created.name}`)
      onCreated(created.id)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  return (
    <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-4 sm:grid-cols-2">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input id={`${id}-name`} className="h-10" placeholder="Revenue" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-unit`}>Unit</Label>
        <Input id={`${id}-unit`} className="h-10" placeholder="MYR million" value={draft.unit} onChange={(event) => setDraft({ ...draft, unit: event.target.value })} />
      </div>
      <div className="flex flex-wrap gap-1.5 sm:col-span-2">
        {METRIC_SUGGESTIONS.map((suggestion) => (
          <Button key={suggestion.name} type="button" size="sm" variant="outline" className="h-7 rounded-full px-3 text-xs" onClick={() => setDraft(suggestion)}>
            {suggestion.name} ({suggestion.unit})
          </Button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive sm:col-span-2">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-fit rounded-full sm:col-span-2" disabled={save.isPending}>
        <Plus aria-hidden />
        {save.isPending ? 'Adding...' : 'Add metric'}
      </Button>
    </form>
  )
}

function MetricEditor({
  companyId,
  metric,
  thisYear,
  firstYear,
  onDeleted,
}: {
  companyId: string
  metric: Metric
  thisYear: number
  firstYear: number
  onDeleted: () => void
}) {
  const id = useId()
  const [names, setNames] = useState({ name: metric.name, unit: metric.unit })
  const [typed, setTyped] = useState<Record<number, string>>({})
  const [error, setError] = useState<string | null>(null)
  const saveMetric = useSaveMetric(companyId)
  const saveValues = useMetricValues(companyId)
  const remove = useDeleteMetric(companyId)

  const stored = new Map(metric.values.map((value) => [value.year, value.value]))
  const earliest = Math.min(firstYear, ...metric.values.map((value) => value.year))
  const years = Array.from({ length: thisYear - earliest + 1 }, (_, index) => thisYear - index)
  const textOf = (year: number) => typed[year] ?? (stored.has(year) ? numberText(stored.get(year)!) : '')
  const changedYears = years.filter((year) => year in typed && textOf(year).trim() !== (stored.has(year) ? numberText(stored.get(year)!) : ''))
  const namesChanged = names.name.trim() !== metric.name || names.unit.trim() !== metric.unit

  async function saveNames() {
    const input = { name: names.name.trim(), unit: names.unit.trim() }
    const problem = metricProblem(input)
    if (problem) return setError(problem.message)
    setError(null)
    try {
      await saveMetric.mutateAsync({ id: metric.id, ...input })
      toast.success('Saved the name')
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function saveYears() {
    const values: { year: number; value: number | null }[] = []
    for (const year of changedYears) {
      const text = textOf(year).trim().replace(/,/g, '')
      const value = text === '' ? null : Number(text)
      const problem = value === null ? null : metricValueProblem(value)
      if (problem) return setError(`${year}: ${problem}`)
      values.push({ year, value })
    }
    setError(null)
    try {
      await saveValues.mutateAsync({ id: metric.id, values })
      setTyped({})
      toast.success(`Saved ${values.length === 1 ? `the ${values[0]!.year} value` : `${values.length} values`}`)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function deleteMetric() {
    try {
      await remove.mutateAsync(metric.id)
      toast.success(`Deleted ${metric.name}`)
      onDeleted()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input id={`${id}-name`} className="h-10" value={names.name} onChange={(event) => setNames({ ...names, name: event.target.value })} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-unit`}>Unit</Label>
          <Input id={`${id}-unit`} className="h-10" value={names.unit} onChange={(event) => setNames({ ...names, unit: event.target.value })} />
        </div>
        {namesChanged ? (
          <Button type="button" className="h-10 rounded-full" disabled={saveMetric.isPending} onClick={() => void saveNames()}>
            Save
          </Button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-xl border">
        <div className="grid grid-cols-[5rem_1fr] bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span>Year</span>
          <span>
            {metric.name} ({metric.unit})
          </span>
        </div>
        <ul className="max-h-72 divide-y overflow-y-auto">
          {years.map((year) => (
            <li key={year} className="grid grid-cols-[5rem_1fr] items-center px-3 py-1.5">
              <Label htmlFor={`${id}-${year}`} className="tabular-nums">
                {year}
              </Label>
              <Input
                id={`${id}-${year}`}
                inputMode="decimal"
                className="h-9"
                value={textOf(year)}
                onChange={(event) => setTyped({ ...typed, [year]: event.target.value })}
              />
            </li>
          ))}
        </ul>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          className="rounded-full text-muted-foreground"
          disabled={metric.targets > 0 || remove.isPending}
          title={metric.targets > 0 ? 'Targets use this metric' : undefined}
          onClick={() => void deleteMetric()}
        >
          <Trash2 aria-hidden />
          Delete metric
        </Button>
        {metric.targets > 0 ? (
          <span className="text-xs text-muted-foreground">
            Used by {metric.targets} {metric.targets === 1 ? 'target' : 'targets'}
          </span>
        ) : null}
        {changedYears.length ? (
          <Button type="button" className="rounded-full" disabled={saveValues.isPending} onClick={() => void saveYears()}>
            {saveValues.isPending ? 'Saving...' : `Save ${changedYears.length === 1 ? '1 value' : `${changedYears.length} values`}`}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
