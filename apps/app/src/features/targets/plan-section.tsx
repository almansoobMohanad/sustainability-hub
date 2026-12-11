import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChartColumn, CircleCheck, Plus, Table2, TrendingUp } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@hub/ui/components/table'
import { cn } from '@hub/ui/lib/utils'
import { GROWTH_LIMITS, growthProblem, waterfallSteps, type TargetPlan } from '@hub/shared/initiatives'
import { can } from '@hub/shared/permissions'
import { scopesLabel, formatPercent } from '@hub/shared/targets'
import { InfoTip } from '@/components/info-tip'
import { useMe } from '@/features/company/me'
import { savingText } from '@/features/initiatives/format'
import { InitiativeDialog } from '@/features/initiatives/initiative-dialog'
import { InitiativeStatusPill } from '@/features/initiatives/parts'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { ACTUAL_SWATCH, ESTIMATE_SWATCH, SAVING_SWATCH, TARGET_LINE_SWATCH, tonnesText } from './format'
import { PlanChart } from './plan-chart'
import { stepDescription } from './plan-text'
import { targetQueryOptions, useSetGrowth, type Target, type TargetPlanView } from './queries'

/*
  A target's plan: the initiatives of its scopes (Reduction > Initiatives) and,
  for an absolute target, whether together they are enough in the target year,
  after the business-as-usual growth people expect. A waterfall (or table)
  goes from the base year through the growth and each initiative to the
  result, next to the target. Intensity targets only list the initiatives: a
  plan per unit would need a forecast of the business metric too.

  Loaded with GET /targets/{id} (the list of targets doesn't carry plans).
*/

export function PlanSection({ target, thisYear }: { target: Target; thisYear: number }) {
  const me = useMe()
  const company = me.company!
  const query = useQuery(targetQueryOptions(company.id, target.id))
  const plan = query.data?.plan
  const canAdd = can(me.role, 'initiatives', 'update') && !target.archivedAt
  const [adding, setAdding] = useState(false)
  const [view, setView] = useState<'chart' | 'table'>('chart')

  const title = target.kind === 'absolute' ? `Your plan for ${target.targetYear}` : 'Initiatives'
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border p-4 md:p-5" aria-labelledby="target-plan">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="target-plan" className="flex items-center gap-1 font-semibold">
            {title}
            <InfoTip label="About the plan">
              {target.kind === 'absolute' ? (
                <>
                  <span>
                    Business as usual: the {target.baseYear} emissions grown by the growth you expect each year (none entered = they stay
                    at the {target.baseYear} level). Then every initiative of {scopesLabel(target.scopes)} that isn&apos;t cancelled takes
                    off its expected saving from its start year on.
                  </span>
                  <span>Estimates, not measurements: the verified figures above show what really happens.</span>
                </>
              ) : (
                <span>
                  The initiatives of {scopesLabel(target.scopes)} that aren&apos;t cancelled. A plan per {target.metric?.unit ?? 'unit'} would
                  also need a forecast of {target.metric?.name ?? 'the business metric'}, so only absolute targets show one.
                </span>
              )}
            </InfoTip>
          </h3>
          <p className="text-sm text-muted-foreground">
            {target.kind === 'absolute'
              ? 'Business as usual, minus what your initiatives should save, against the target'
              : `What the company plans to do for ${scopesLabel(target.scopes)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {plan?.figures && plan.figures.counted.length ? (
            <div className="flex rounded-full border p-0.5" role="group" aria-label="Plan view">
              {(
                [
                  ['chart', 'Chart', ChartColumn],
                  ['table', 'Table', Table2],
                ] as const
              ).map(([value, label, Icon]) => (
                <Button
                  key={value}
                  size="sm"
                  variant={view === value ? 'secondary' : 'ghost'}
                  className="h-7 rounded-full px-3"
                  aria-pressed={view === value}
                  onClick={() => setView(value)}
                >
                  <Icon data-icon="inline-start" aria-hidden />
                  {label}
                </Button>
              ))}
            </div>
          ) : null}
          {canAdd ? (
            <Button variant="outline" size="sm" className="h-8 rounded-full" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Add initiative
            </Button>
          ) : null}
        </div>
      </div>

      {query.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : query.isError || !plan ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(query.error)}
        </p>
      ) : (
        <>
          {target.kind === 'absolute' ? (
            // A new revision (saved here or by someone else) starts the field afresh
            <Growth key={query.data!.revision} target={query.data!} canEdit={can(me.role, 'targets', 'update') && !target.archivedAt} />
          ) : null}
          {plan.figures ? <Figures plan={plan.figures} /> : null}
          {plan.figures && plan.figures.counted.length ? (
            view === 'chart' ? (
              <>
                <PlanChart plan={plan.figures} baseYear={target.baseYear} />
                <Legend growth={Math.abs(plan.figures.growthKg) > 1e-9} />
              </>
            ) : (
              <PlanTable plan={plan.figures} baseYear={target.baseYear} />
            )
          ) : null}
          <Initiatives plan={plan} target={target} />
        </>
      )}

      {adding ? (
        <InitiativeDialog
          companyId={company.id}
          meId={me.user.id}
          initiative={null}
          initialScope={target.scopes[0] ?? null}
          thisYear={thisYear}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </section>
  )
}

/** Business-as-usual growth: shown to everyone, changed by Admins and Managers (Save appears after a change) */
function Growth({ target, canEdit }: { target: Target; canEdit: boolean }) {
  const id = useId()
  const me = useMe()
  const save = useSetGrowth(me.company!.id)
  const stored = target.growthPercent === null ? '' : String(target.growthPercent)
  const [text, setText] = useState(stored)
  const [error, setError] = useState<string | null>(null)
  const changed = text.trim() !== stored

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = text.trim()
    const value = trimmed === '' ? null : /^-?\d*\.?\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
    const problem = value !== null && Number.isNaN(value) ? 'Enter a number, such as 3 or -1.5.' : growthProblem(value)
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    try {
      await save.mutateAsync({ id: target.id, revision: target.revision, growthPercent: value })
      toast.success(value === null ? 'Growth cleared' : `Growth set to ${formatPercent(value)} a year`)
    } catch (failure) {
      setError(
        failure instanceof ApiRequestError && failure.code === 'target_changed'
          ? 'Someone changed this target meanwhile. Reload the page and try again.'
          : errorMessage(failure),
      )
    }
  }

  const info = (
    <InfoTip label="About business-as-usual growth">
      How much the emissions would grow each year without any initiative, for example because the business grows. Negative when it shrinks.
      Leave it empty for none. Between {GROWTH_LIMITS.min}% and {GROWTH_LIMITS.max}%.
    </InfoTip>
  )
  if (!canEdit) {
    return (
      <p className="flex items-center gap-1 text-sm">
        <span className="text-muted-foreground">Business-as-usual growth:</span>
        <span className="font-medium">
          {target.growthPercent === null ? 'none entered' : `${target.growthPercent > 0 ? '+' : ''}${formatPercent(target.growthPercent)} a year`}
        </span>
        {info}
      </p>
    )
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {/* On phones the label and its (i) take their own line, the field and "a year" the next */}
        <span className="flex basis-full items-center gap-1 sm:basis-auto">
          <label htmlFor={id} className="text-sm text-muted-foreground">
            Business-as-usual growth
          </label>
          {info}
        </span>
        <div className="flex h-9 w-28 items-center rounded-md border shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
          <input
            id={id}
            inputMode="decimal"
            className="h-full min-w-0 flex-1 rounded-md bg-transparent px-3 text-sm outline-none"
            placeholder="0"
            value={text}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => setText(event.target.value)}
          />
          <span className="pr-3 text-sm text-muted-foreground">%</span>
        </div>
        <span className="text-sm text-muted-foreground">a year</span>
        {changed ? (
          <Button type="submit" size="sm" className="h-8 rounded-full" disabled={save.isPending}>
            {save.isPending ? 'Saving...' : 'Save'}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}

function Figures({ plan }: { plan: TargetPlan }) {
  const figure = (label: string, value: ReactNode, note?: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold tracking-tight tabular-nums">{value}</dd>
      {note ? <dd className="text-xs text-muted-foreground">{note}</dd> : null}
    </div>
  )
  const Icon = plan.reaches ? CircleCheck : TrendingUp
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {figure(`Business as usual, ${plan.year}`, `${tonnesText(plan.bauKg)} t`)}
        {figure('Initiatives save', `${tonnesText(plan.reductionKg)} t`, `${plan.counted.length} running by ${plan.year}`)}
        {figure('With your plan', `${tonnesText(plan.planKg)} t`)}
        {figure('Target', `${tonnesText(plan.targetKg)} t`)}
      </dl>
      <p className="inline-flex items-start gap-1.5 text-sm">
        <Icon
          className={cn('mt-0.5 size-4 shrink-0', plan.reaches ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400')}
          aria-hidden
        />
        <span>
          {plan.reaches
            ? plan.gapKg < -0.5
              ? `Your plan reaches the target, with ${tonnesText(-plan.gapKg)} t CO2e to spare`
              : 'Your plan reaches the target'
            : `Your plan is ${tonnesText(plan.gapKg)} t CO2e short of the target in ${plan.year}`}
        </span>
      </p>
    </div>
  )
}

function Legend({ growth }: { growth: boolean }) {
  const item = (swatch: string, label: string) => (
    <li className="flex items-center gap-1.5">
      <span className={swatch} aria-hidden />
      {label}
    </li>
  )
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
      {item(`size-2.5 rounded-sm ${ACTUAL_SWATCH}`, 'Emissions')}
      {growth ? item(`size-2.5 rounded-sm ${ESTIMATE_SWATCH}`, 'Business-as-usual growth') : null}
      {item(`size-2.5 rounded-sm ${SAVING_SWATCH}`, 'Saved by initiatives')}
      {item(`w-3 ${TARGET_LINE_SWATCH}`, 'Target')}
    </ul>
  )
}

function PlanTable({ plan, baseYear }: { plan: TargetPlan; baseYear: number }) {
  const steps = waterfallSteps(plan, baseYear)
  return (
    <div className="overflow-hidden rounded-lg border">
      <Table>
        <TableHeader className="bg-muted/40 [&_th]:h-9 [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground">
          <TableRow className="hover:bg-transparent">
            <TableHead className="pl-3">Step</TableHead>
            <TableHead className="text-right">Change (t)</TableHead>
            <TableHead className="pr-3 text-right">After (t)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {steps.map((step, index) => {
            const total = step.kind === 'base' || step.kind === 'plan'
            const after = total ? step.value : step.to
            const change = total ? null : step.to - step.from
            return (
              <TableRow key={index} className={cn(total && 'font-medium')}>
                <TableCell className="max-w-0 truncate pl-3" title={stepDescription(step, plan)}>
                  {step.kind === 'base' ? `Base year ${step.label}` : step.label}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {change === null ? '' : `${change > 0 ? '+' : '−'}${tonnesText(Math.abs(change))}`}
                </TableCell>
                <TableCell className="pr-3 text-right tabular-nums">{tonnesText(after)}</TableCell>
              </TableRow>
            )
          })}
          <TableRow>
            <TableCell className="pl-3 text-muted-foreground">Target {plan.year}</TableCell>
            <TableCell />
            <TableCell className="pr-3 text-right tabular-nums text-muted-foreground">{tonnesText(plan.targetKg)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  )
}

/** The initiatives that count (links to each), and those that start too late for the target year */
function Initiatives({ plan, target }: { plan: TargetPlanView; target: Target }) {
  if (plan.initiatives.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No initiatives for {scopesLabel(target.scopes)} yet.{' '}
        <Link to="/reduction/initiatives" className="underline underline-offset-4">
          Initiatives
        </Link>
      </p>
    )
  }
  // Initiatives that start after the target year are listed apart, so "Counted" means counted
  const late = new Set(plan.figures?.later.map((item) => item.id) ?? [])
  const counted = plan.initiatives.filter((initiative) => !late.has(initiative.id))
  const later = plan.initiatives.filter((initiative) => late.has(initiative.id))
  return (
    <div className="flex flex-col gap-4">
      {counted.length ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">Counted initiatives</h4>
          <InitiativeLinks initiatives={counted} />
        </div>
      ) : null}
      {later.length ? (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">Starting after {target.targetYear}</h4>
          <p className="text-xs text-muted-foreground">
            {later.length === 1 ? 'It doesn’t' : 'They don’t'} help this target, because the target year comes first.
          </p>
          <InitiativeLinks initiatives={later} />
        </div>
      ) : null}
    </div>
  )
}

function InitiativeLinks({ initiatives }: { initiatives: TargetPlanView['initiatives'] }) {
  return (
    <ul className="divide-y overflow-hidden rounded-lg border">
      {initiatives.map((initiative) => (
        <li key={initiative.id}>
          <Link
            to="/reduction/initiatives/$initiativeId"
            params={{ initiativeId: initiative.id }}
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/60"
          >
            <span className="w-full min-w-0 truncate font-medium sm:w-auto sm:flex-1">{initiative.title}</span>
            <InitiativeStatusPill status={initiative.status} />
            <span className="text-muted-foreground tabular-nums">
              {savingText(initiative.kgPerYear)} from {initiative.startYear}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
