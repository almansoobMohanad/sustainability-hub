import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { cn } from '@hub/ui/lib/utils'
import {
  METRIC_SUGGESTIONS,
  PRESET_INFO,
  TARGET_LIMITS,
  TARGET_PRESETS,
  TARGET_SCOPES,
  formatPercent,
  metricProblem,
  metricValueProblem,
  presetMatches,
  presetValues,
  sbtiPercent,
  suggestedTargetName,
  targetProblem,
  yearlyPercent,
  type TargetInput,
  type TargetKind,
  type TargetPreset,
  type TargetScope,
} from '@hub/shared/targets'
import { InfoTip } from '@/components/info-tip'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { tonnesText } from './format'
import {
  baseYearsQueryOptions,
  useCreateTarget,
  useMetricValues,
  useSaveMetric,
  useUpdateTarget,
  type Metric,
  type Target,
} from './queries'

/*
  Setting or changing a target. A starting point (preset) fills in the scopes,
  years and reduction; people may change everything afterwards (the target only
  keeps the preset's name while it still meets it, which the form says).

  The base year is chosen from complete years with VERIFIED entries of the
  chosen scopes; the form shows each year's tonnes, and the target's tonnes
  follow as people type. An intensity target needs a business metric and its
  base year value: both can be entered right here (other years: Business
  metrics on the Targets page).

  Mounted only while open, so it starts fresh.
*/

const NEW_METRIC = 'new'

type MilestoneDraft = { key: number; year: string; reductionPercent: string }

type Draft = {
  preset: TargetPreset
  scopes: TargetScope[]
  kind: TargetKind
  /** A metric's id, NEW_METRIC or '' */
  metricId: string
  newMetric: { name: string; unit: string }
  /** The chosen metric's value in the base year as typed; null = the stored one (follows the base year and metric) */
  baseValue: string | null
  baseYear: string
  targetYear: string
  reductionPercent: string
  milestones: MilestoneDraft[]
  /** '' = use the suggested name */
  name: string
  notes: string
  reason: string
}

type ErrorField = keyof TargetInput | 'newMetric' | 'baseValue' | 'reason'
type Errors = Partial<Record<ErrorField, string>>

let milestoneKey = 0
const numberText = (value: number) => String(Math.round(value * 100) / 100)

function startDraft(target: Target | null, metrics: Metric[], thisYear: number): Draft {
  if (target) {
    return {
      preset: target.preset,
      scopes: target.scopes,
      kind: target.kind,
      metricId: target.metric?.id ?? '',
      newMetric: { name: '', unit: '' },
      baseValue: null,
      baseYear: String(target.baseYear),
      targetYear: String(target.targetYear),
      reductionPercent: numberText(target.reductionPercent),
      milestones: target.milestones.map((milestone) => ({
        key: ++milestoneKey,
        year: String(milestone.year),
        reductionPercent: numberText(milestone.reductionPercent),
      })),
      name: target.name,
      notes: target.notes ?? '',
      reason: '',
    }
  }
  const preset: TargetPreset = 'sbti_15'
  const baseYear = thisYear - 1
  const values = presetValues(preset, baseYear, thisYear)
  return {
    preset,
    scopes: values.scopes,
    kind: 'absolute',
    metricId: metrics[0]?.id ?? NEW_METRIC,
    newMetric: { name: '', unit: '' },
    baseValue: null,
    baseYear: '',
    targetYear: String(values.targetYear),
    reductionPercent: numberText(values.reductionPercent),
    milestones: [],
    name: '',
    notes: '',
    reason: '',
  }
}

const toNumber = (text: string) => (text.trim() === '' ? Number.NaN : Number(text.replace(/,/g, '')))

/** The target as the API takes it, from the form (the suggested name when none is typed) */
function inputOf(draft: Draft, metricId: string | null): TargetInput {
  const base = {
    scopes: draft.scopes,
    kind: draft.kind,
    reductionPercent: toNumber(draft.reductionPercent),
    targetYear: toNumber(draft.targetYear),
  }
  return {
    ...base,
    name: draft.name.trim() || suggestedTargetName(base),
    metricId: draft.kind === 'intensity' ? metricId : null,
    baseYear: toNumber(draft.baseYear),
    preset: draft.preset,
    milestones: draft.milestones.map((milestone) => ({
      year: toNumber(milestone.year),
      reductionPercent: toNumber(milestone.reductionPercent),
    })),
    notes: draft.notes.trim() || null,
  }
}

function Field({ id, label, error, info, children, className }: { id: string; label: string; error?: string; info?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid min-w-0 grid-cols-1 content-start gap-2', className)}>
      <div className="flex h-5 items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {info ? <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip> : null}
      </div>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const invalid = (id: string, error?: string) => (error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})

function Group({ title, info, children }: { title: string; info?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <legend className="mb-3 flex items-center gap-1 text-sm font-semibold">
        {title}
        {info ? <InfoTip label={`About ${title.toLowerCase()}`}>{info}</InfoTip> : null}
      </legend>
      {children}
    </fieldset>
  )
}

export function TargetDialog({
  companyId,
  target,
  metrics,
  thisYear,
  onClose,
  onSaved,
}: {
  companyId: string
  /** null = a new target */
  target: Target | null
  metrics: Metric[]
  thisYear: number
  onClose: () => void
  onSaved?: (target: Target) => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(() => startDraft(target, metrics, thisYear))
  const [errors, setErrors] = useState<Errors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // A metric created by an earlier attempt that then failed: reuse it instead of creating it twice
  const [createdMetricId, setCreatedMetricId] = useState<string | null>(null)
  const create = useCreateTarget(companyId)
  const update = useUpdateTarget(companyId)
  const saveMetric = useSaveMetric(companyId)
  const saveValues = useMetricValues(companyId)

  const baseYears = useQuery(baseYearsQueryOptions(companyId, draft.scopes))
  const options = baseYears.data?.years ?? []
  // A new target starts at the latest year with verified data
  const baseYear = draft.baseYear || (target ? '' : String(options[0]?.year ?? ''))
  const chosenBase = options.find((option) => String(option.year) === baseYear)

  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }))

  /** A preset fills in its scopes, target year and reduction for the chosen base year */
  function choosePreset(preset: TargetPreset) {
    const year = Number(baseYear) || thisYear - 1
    const values = presetValues(preset, year, thisYear)
    setDraft((current) => ({
      ...current,
      preset,
      scopes: preset === 'custom' ? current.scopes : values.scopes,
      kind: preset === 'custom' ? current.kind : 'absolute',
      targetYear: String(values.targetYear),
      reductionPercent: numberText(values.reductionPercent),
      milestones: [],
    }))
  }

  /** Years change: the 1.5 °C pace keeps its 4.2% a year */
  function setYears(changes: { baseYear?: string; targetYear?: string }) {
    setDraft((current) => {
      // A new base year: its own stored metric value, unless people type one
      const next = { ...current, ...changes, ...(changes.baseYear ? { baseValue: null } : {}) }
      if (next.preset === 'sbti_15') {
        const base = Number(next.baseYear || baseYear)
        const end = Number(next.targetYear)
        if (base && end > base) next.reductionPercent = numberText(sbtiPercent(base, end))
      }
      return next
    })
  }

  function toggleScope(scope: TargetScope) {
    setDraft((current) => {
      const scopes = current.scopes.includes(scope) ? current.scopes.filter((item) => item !== scope) : [...current.scopes, scope]
      return { ...current, scopes: scopes.sort((a, b) => a - b) }
    })
  }

  const metricId = draft.metricId === NEW_METRIC ? createdMetricId : draft.metricId || null
  const chosenMetric = metrics.find((metric) => metric.id === draft.metricId)
  const input = inputOf({ ...draft, baseYear }, draft.metricId === NEW_METRIC ? (createdMetricId ?? NEW_METRIC) : metricId)
  const presetKept = presetMatches(input)

  // The live figures: base and target in tonnes (or tonnes per unit)
  const metricUnit = draft.metricId === NEW_METRIC ? draft.newMetric.unit.trim() : chosenMetric?.unit
  const storedBaseValue = chosenMetric?.values.find((value) => String(value.year) === baseYear)?.value
  const baseValueText = draft.baseValue ?? (storedBaseValue ? numberText(storedBaseValue) : '')
  const baseMetricValue = toNumber(baseValueText)
  const baseValue =
    chosenBase === undefined
      ? null
      : draft.kind === 'absolute'
        ? chosenBase.kg
        : baseMetricValue > 0
          ? chosenBase.kg / baseMetricValue
          : null
  const unit = draft.kind === 'intensity' ? `t CO2e per ${metricUnit || 'unit'}` : 't CO2e'
  const percentOk = input.reductionPercent > 0 && input.reductionPercent <= 100
  const yearsOk = input.targetYear > input.baseYear

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFailure(null)
    const found: Errors = {}
    const problem = targetProblem({ ...input, metricId: draft.kind === 'intensity' ? (metricId ?? NEW_METRIC) : null }, thisYear)
    if (problem) found[problem.field] = problem.message
    if (draft.kind === 'intensity') {
      if (draft.metricId === NEW_METRIC && !createdMetricId) {
        const metric = metricProblem(draft.newMetric)
        if (metric) found.newMetric = metric.message
      }
      const valueProblem = metricValueProblem(baseMetricValue)
      if (valueProblem) found.baseValue = valueProblem
    }
    if (draft.reason.length > TARGET_LIMITS.reason) found.reason = `Keep the reason under ${TARGET_LIMITS.reason} characters.`
    if (Object.keys(found).length) {
      setErrors(found)
      const field = Object.keys(found)[0]
      document.getElementById(`${id}-${field}`)?.focus()
      return
    }
    setErrors({})
    setSaving(true)
    try {
      let finalMetricId = draft.kind === 'intensity' ? metricId : null
      if (draft.kind === 'intensity') {
        if (!finalMetricId) {
          const created = await saveMetric.mutateAsync({ name: draft.newMetric.name.trim(), unit: draft.newMetric.unit.trim() })
          finalMetricId = created.id
          setCreatedMetricId(created.id)
        }
        const stored = metrics.find((metric) => metric.id === finalMetricId)?.values.find((value) => value.year === input.baseYear)?.value
        if (stored !== baseMetricValue) {
          await saveValues.mutateAsync({ id: finalMetricId, values: [{ year: input.baseYear, value: baseMetricValue }] })
        }
      }
      const body = { ...input, metricId: finalMetricId }
      const saved = target
        ? await update.mutateAsync({ ...body, id: target.id, revision: target.revision, reason: draft.reason.trim() || null })
        : await create.mutateAsync(body)
      toast.success(target ? 'Saved the changes' : `Set the target "${saved.name}"`)
      onSaved?.(saved)
      onClose()
    } catch (error) {
      setFailure(
        error instanceof ApiRequestError && error.code === 'target_changed'
          ? 'Someone changed this target meanwhile. Close this window to see their changes, then try again.'
          : errorMessage(error),
      )
    } finally {
      setSaving(false)
    }
  }

  const presetCard = (preset: TargetPreset) => {
    const info = PRESET_INFO[preset]
    const chosen = draft.preset === preset
    return (
      <label
        key={preset}
        className={cn(
          'flex cursor-pointer flex-col gap-1 rounded-xl border p-3 text-sm transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
          chosen ? 'border-emerald-600 bg-emerald-50/60 dark:border-emerald-400 dark:bg-emerald-950/30' : 'hover:bg-muted/50',
        )}
      >
        <input type="radio" name={`${id}-preset`} className="sr-only" checked={chosen} onChange={() => choosePreset(preset)} />
        <span className="font-medium">{info.label}</span>
        <span className="text-xs text-muted-foreground">{info.info}</span>
      </label>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-6">
          <DialogHeader>
            <DialogTitle>{target ? 'Edit target' : 'Set a reduction target'}</DialogTitle>
            <DialogDescription>
              Progress is measured on verified entries of complete calendar years, against the base year.
            </DialogDescription>
          </DialogHeader>

          <fieldset className="grid min-w-0 grid-cols-1 gap-3">
            <legend className="mb-3 text-sm font-semibold">Starting point</legend>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Starting point">
              {TARGET_PRESETS.map(presetCard)}
            </div>
            {draft.preset !== 'custom' && !presetKept ? (
              <p className="text-sm text-muted-foreground" role="status">
                With these choices the target no longer follows “{PRESET_INFO[draft.preset].label}”, so it&apos;s saved as an own target.
              </p>
            ) : null}
          </fieldset>

          <Group title="What it covers">
            <Field id={`${id}-scopes`} label="Scopes" error={errors.scopes} info="The scopes whose emissions are added up. The same scopes count in the base year and every later year.">
              <div id={`${id}-scopes`} className="flex w-fit rounded-full border p-0.5" role="group" aria-label="Scopes" tabIndex={-1}>
                {TARGET_SCOPES.map((scope) => (
                  <Button
                    key={scope}
                    type="button"
                    size="sm"
                    variant={draft.scopes.includes(scope) ? 'secondary' : 'ghost'}
                    className="h-8 rounded-full px-3"
                    aria-pressed={draft.scopes.includes(scope)}
                    onClick={() => toggleScope(scope)}
                  >
                    Scope {scope}
                  </Button>
                ))}
              </div>
            </Field>
            <Field
              id={`${id}-kind`}
              label="Measured as"
              info={
                <>
                  <span>Absolute: total tonnes CO2e. What the climate sees, and what most commitments ask for.</span>
                  <span>
                    Intensity: tonnes CO2e per unit of something the business does (revenue, tonnes produced, floor area), so growth doesn&apos;t
                    hide progress. Needs that figure for every year.
                  </span>
                </>
              }
            >
              <div id={`${id}-kind`} className="flex w-fit rounded-full border p-0.5" role="group" aria-label="Measured as">
                {(['absolute', 'intensity'] as const).map((kind) => (
                  <Button
                    key={kind}
                    type="button"
                    size="sm"
                    variant={draft.kind === kind ? 'secondary' : 'ghost'}
                    className="h-8 rounded-full px-4"
                    aria-pressed={draft.kind === kind}
                    onClick={() => set('kind')(kind)}
                  >
                    {kind === 'absolute' ? 'Absolute' : 'Intensity'}
                  </Button>
                ))}
              </div>
            </Field>

            {draft.kind === 'intensity' ? (
              <>
                <Field id={`${id}-metricId`} label="Per" error={errors.metricId}>
                  <Select
                    value={draft.metricId}
                    onValueChange={(value) => setDraft((current) => ({ ...current, metricId: value, baseValue: null }))}
                  >
                    <SelectTrigger id={`${id}-metricId`} className="h-10 w-full" {...invalid(`${id}-metricId`, errors.metricId)}>
                      <SelectValue placeholder="Choose a business metric" />
                    </SelectTrigger>
                    <SelectContent>
                      {metrics.map((metric) => (
                        <SelectItem key={metric.id} value={metric.id}>
                          {metric.name} ({metric.unit})
                        </SelectItem>
                      ))}
                      <SelectItem value={NEW_METRIC}>New business metric...</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field
                  id={`${id}-baseValue`}
                  label={`${draft.metricId === NEW_METRIC ? draft.newMetric.name.trim() || 'Its value' : (chosenMetric?.name ?? 'Its value')} in ${baseYear || 'the base year'}`}
                  error={errors.baseValue}
                  info="The base year's figure the emissions are divided by. Enter the other years under Business metrics on the Targets page."
                >
                  <Input
                    id={`${id}-baseValue`}
                    inputMode="decimal"
                    className="h-10"
                    value={baseValueText}
                    onChange={(event) => set('baseValue')(event.target.value)}
                    {...invalid(`${id}-baseValue`, errors.baseValue)}
                  />
                </Field>
                {draft.metricId === NEW_METRIC && !createdMetricId ? (
                  <div className="grid min-w-0 grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2">
                    <Field id={`${id}-newMetric`} label="Metric name" error={errors.newMetric}>
                      <Input
                        id={`${id}-newMetric`}
                        className="h-10"
                        placeholder="Revenue"
                        value={draft.newMetric.name}
                        onChange={(event) => set('newMetric')({ ...draft.newMetric, name: event.target.value })}
                        {...invalid(`${id}-newMetric`, errors.newMetric)}
                      />
                    </Field>
                    <Field id={`${id}-newMetricUnit`} label="Unit">
                      <Input
                        id={`${id}-newMetricUnit`}
                        className="h-10"
                        placeholder="MYR million"
                        value={draft.newMetric.unit}
                        onChange={(event) => set('newMetric')({ ...draft.newMetric, unit: event.target.value })}
                      />
                    </Field>
                    <div className="flex flex-wrap gap-1.5 sm:col-span-2">
                      {METRIC_SUGGESTIONS.map((suggestion) => (
                        <Button
                          key={suggestion.name}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 rounded-full px-3 text-xs"
                          onClick={() => set('newMetric')(suggestion)}
                        >
                          {suggestion.name} ({suggestion.unit})
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </Group>

          <Group title="Years and reduction">
            <Field
              id={`${id}-baseYear`}
              label="Base year"
              error={errors.baseYear}
              info="The year progress is measured against: a complete year with verified entries of these scopes. Choose a typical year; its figures are kept with the target."
            >
              <Select value={baseYear} onValueChange={(value) => setYears({ baseYear: value })}>
                <SelectTrigger id={`${id}-baseYear`} className="h-10 w-full" {...invalid(`${id}-baseYear`, errors.baseYear)}>
                  <SelectValue placeholder={baseYears.isPending ? 'Loading...' : 'No year with verified data'} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option.year} value={String(option.year)}>
                      {option.year} · {tonnesText(option.kg)} t CO2e
                    </SelectItem>
                  ))}
                  {/* The target's own base year, even if it has no verified data any more */}
                  {baseYear && !chosenBase ? <SelectItem value={baseYear}>{baseYear} · no verified data</SelectItem> : null}
                </SelectContent>
              </Select>
              {!baseYears.isPending && options.length === 0 ? (
                <p className="text-sm text-muted-foreground">No complete year has verified entries of these scopes yet.</p>
              ) : chosenBase?.pending ? (
                <p className="text-sm text-muted-foreground">
                  {chosenBase.pending} pending {chosenBase.pending === 1 ? 'entry is' : 'entries are'} left out until verified.
                </p>
              ) : null}
            </Field>
            <Field id={`${id}-targetYear`} label="Target year" error={errors.targetYear}>
              <Input
                id={`${id}-targetYear`}
                inputMode="numeric"
                className="h-10"
                value={draft.targetYear}
                onChange={(event) => setYears({ targetYear: event.target.value })}
                {...invalid(`${id}-targetYear`, errors.targetYear)}
              />
            </Field>
            <Field id={`${id}-reductionPercent`} label="Reduction" error={errors.reductionPercent}>
              <div className="relative">
                <Input
                  id={`${id}-reductionPercent`}
                  inputMode="decimal"
                  className="h-10 pr-20"
                  value={draft.reductionPercent}
                  onChange={(event) => set('reductionPercent')(event.target.value)}
                  {...invalid(`${id}-reductionPercent`, errors.reductionPercent)}
                />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">% less</span>
              </div>
            </Field>
            <div className="flex min-w-0 flex-col justify-end gap-0.5 text-sm" aria-live="polite">
              {baseValue !== null && percentOk && yearsOk ? (
                <>
                  <span>
                    <span className="font-semibold tabular-nums">{tonnesText(baseValue)}</span> →{' '}
                    <span className="font-semibold tabular-nums">{tonnesText(baseValue * (1 - input.reductionPercent / 100))}</span>{' '}
                    <span className="text-muted-foreground">{unit}</span>
                  </span>
                  <span className="text-muted-foreground">
                    About {formatPercent(yearlyPercent(input))} of {input.baseYear} less each year
                  </span>
                </>
              ) : null}
            </div>
          </Group>

          <fieldset className="grid min-w-0 grid-cols-1 gap-3">
            <legend className="mb-3 flex items-center gap-1 text-sm font-semibold">
              Milestones
              <span className="font-normal text-muted-foreground">(optional)</span>
              <InfoTip label="About milestones">
                Checkpoints on the way, such as 20% less by 2028. Without them the path is a straight line from the base year to the target year.
              </InfoTip>
            </legend>
            {draft.milestones.map((milestone, index) => (
              <div key={milestone.key} className="flex min-w-0 items-end gap-2">
                <Field id={`${id}-milestone-${index}-year`} label="Year" className="w-28">
                  <Input
                    id={`${id}-milestone-${index}-year`}
                    aria-label={`Milestone ${index + 1}: year`}
                    inputMode="numeric"
                    className="h-10"
                    value={milestone.year}
                    onChange={(event) =>
                      set('milestones')(draft.milestones.map((item) => (item.key === milestone.key ? { ...item, year: event.target.value } : item)))
                    }
                  />
                </Field>
                <Field id={`${id}-milestone-${index}-percent`} label="Reduction" className="w-36">
                  <div className="relative">
                    <Input
                      id={`${id}-milestone-${index}-percent`}
                      aria-label={`Milestone ${index + 1}: reduction in percent`}
                      inputMode="decimal"
                      className="h-10 pr-16"
                      value={milestone.reductionPercent}
                      onChange={(event) =>
                        set('milestones')(
                          draft.milestones.map((item) => (item.key === milestone.key ? { ...item, reductionPercent: event.target.value } : item)),
                        )
                      }
                    />
                    <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground">% less</span>
                  </div>
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-10 text-muted-foreground"
                  aria-label={`Remove the milestone of ${milestone.year || 'this row'}`}
                  onClick={() => set('milestones')(draft.milestones.filter((item) => item.key !== milestone.key))}
                >
                  <X aria-hidden />
                </Button>
              </div>
            ))}
            {errors.milestones ? (
              <p id={`${id}-milestones`} tabIndex={-1} className="text-sm text-destructive">
                {errors.milestones}
              </p>
            ) : null}
            {draft.milestones.length < TARGET_LIMITS.milestones ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit rounded-full"
                onClick={() => {
                  const base = Number(baseYear)
                  const end = Number(draft.targetYear)
                  const last = Math.max(base, ...draft.milestones.map((item) => Number(item.year) || 0))
                  const year = base && end > last + 1 ? Math.round((last + end) / 2) : ''
                  set('milestones')([...draft.milestones, { key: ++milestoneKey, year: String(year), reductionPercent: '' }])
                }}
              >
                <Plus aria-hidden />
                Add milestone
              </Button>
            ) : null}
          </fieldset>

          <Group title="Name and notes">
            <Field id={`${id}-name`} label="Name" error={errors.name} className="sm:col-span-2">
              <Input
                id={`${id}-name`}
                className="h-10"
                placeholder={suggestedTargetName(input)}
                value={draft.name}
                maxLength={TARGET_LIMITS.name + 20}
                onChange={(event) => set('name')(event.target.value)}
                {...invalid(`${id}-name`, errors.name)}
              />
            </Field>
            <Field
              id={`${id}-notes`}
              label="Notes"
              error={errors.notes}
              className="sm:col-span-2"
              info="For example what the target is based on, what's left out and why, or who approved it."
            >
              <Textarea
                id={`${id}-notes`}
                className="min-h-20 resize-none [field-sizing:content]"
                value={draft.notes}
                onChange={(event) => set('notes')(event.target.value)}
                {...invalid(`${id}-notes`, errors.notes)}
              />
            </Field>
            {target ? (
              <Field
                id={`${id}-reason`}
                label="Reason for the change"
                error={errors.reason}
                className="sm:col-span-2"
                info="Saved in the target's history. Reports such as IFRS S2 ask companies to explain changes to their targets."
              >
                <Textarea
                  id={`${id}-reason`}
                  className="min-h-16 resize-none [field-sizing:content]"
                  value={draft.reason}
                  onChange={(event) => set('reason')(event.target.value)}
                  {...invalid(`${id}-reason`, errors.reason)}
                />
              </Field>
            ) : null}
          </Group>

          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={saving}>
              {saving ? 'Saving...' : target ? 'Save changes' : 'Set target'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
