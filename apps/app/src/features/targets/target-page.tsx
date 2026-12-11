import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, ChartColumn, CircleCheck, CircleHelp, Info, MoreHorizontal, Pencil, Table2, TrendingUp, TriangleAlert } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hub/ui/components/dropdown-menu'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@hub/ui/components/table'
import { cn } from '@hub/ui/lib/utils'
import { PRESET_INFO, TREND_MIN_YEARS, formatPercent, plannedPercent, progressShare, sortedMilestones } from '@hub/shared/targets'
import { can } from '@hub/shared/permissions'
import { InfoTip } from '@/components/info-tip'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { dateText } from '@/features/certifications/format'
import { errorMessage } from '@/lib/api'
import {
  ACTUAL_SWATCH,
  ESTIMATE_SWATCH,
  PATH_SWATCH,
  TREND_SWATCH,
  coverageText,
  gapText,
  goalText,
  monthsText,
  rangeText,
  reductionText,
  tonnesText,
  valueText,
  valueUnit,
} from './format'
import { TargetHistorySheet } from './history-sheet'
import { MetricsDialog } from './metrics-dialog'
import { PlanSection } from './plan-section'
import { targetsQueryOptions, useArchiveTarget, type Target } from './queries'
import { TargetChart } from './target-chart'
import { TargetDialog } from './target-dialog'
import { DeleteTargetDialog, RebaseDialog } from './target-dialogs'
import { TargetStatusPill } from './target-parts'

/*
  One target: where it stands, its figures over the years against its path
  (chart or table), this year so far with an estimate for the whole year, the
  trend of the complete years with its likely range, the plan (initiatives
  against business-as-usual growth, plan-section.tsx), data gaps that make a year look better
  than it is, its milestones and notes. Admins and Managers edit it, update its
  base year figures when they changed, and archive it; Admins delete it.

  The data comes from the same request as the Targets page (a company keeps at
  most 30 targets), so going back and forth costs nothing.
*/

type OpenDialog = 'edit' | 'rebase' | 'delete' | 'metrics' | null

export function TargetPage({ targetId }: { targetId: string }) {
  const me = useMe()
  const company = me.company!
  const canEdit = can(me.role, 'targets', 'update')
  const canDelete = can(me.role, 'targets', 'delete')
  const navigate = useNavigate()
  const query = useQuery(targetsQueryOptions(company.id))
  const archive = useArchiveTarget(company.id)
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const target = query.data?.targets.find((item) => item.id === targetId)
  const thisYear = query.data?.thisYear ?? new Date().getFullYear()

  async function setArchived(value: boolean) {
    if (!target) return
    try {
      await archive.mutateAsync({ id: target.id, archive: value })
      toast.success(value ? `Archived "${target.name}"` : `Restored "${target.name}"`, {
        action: {
          label: 'Undo',
          onClick: () => void archive.mutateAsync({ id: target.id, archive: !value }).catch((error) => toast.error(errorMessage(error))),
        },
      })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const back = (
    <Button asChild variant="ghost" size="sm" className="w-fit rounded-full px-2 text-muted-foreground">
      <Link to="/reduction/targets">
        <ArrowLeft aria-hidden />
        All targets
      </Link>
    </Button>
  )

  if (query.isPending) {
    return (
      <>
        <PageHeader title="Targets" />
        <PageBody className="max-w-6xl" >
          {back}
          <Skeleton className="h-10 w-80" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-80 w-full rounded-xl" />
        </PageBody>
      </>
    )
  }
  if (query.isError || !target) {
    return (
      <>
        <PageHeader title="Targets" />
        <PageBody className="max-w-6xl">
          {back}
          <p role={query.isError ? 'alert' : undefined} className={cn('text-sm', query.isError && 'text-destructive')}>
            {query.isError ? errorMessage(query.error) : 'This target no longer exists.'}
          </p>
        </PageBody>
      </>
    )
  }

  const { progress } = target
  const archived = Boolean(target.archivedAt)
  const missingMetricYears =
    target.kind === 'intensity' ? progress.years.filter((year) => year.entries > 0 && year.metricValue === null).map((year) => year.year) : []

  return (
    <>
      <PageHeader title="Targets" />
      <PageBody className="max-w-6xl">
        {back}
        <PageTitle
          title={target.name}
          infoLabel="About this target"
          info={
            <>
              <span>
                Progress is measured on verified entries of complete calendar years. The {target.baseYear} figures were kept when the
                target was set{target.baseSetBy ? ` (by ${target.baseSetBy.name}, ${dateText(target.baseSetAt.slice(0, 10))})` : ''}, so
                later corrections show as a change to confirm.
              </span>
              {target.preset !== 'custom' ? <span>{PRESET_INFO[target.preset].info}</span> : null}
            </>
          }
          actions={
            <>
              <TargetHistorySheet companyId={company.id} targetId={target.id} title="History of this target" />
              {canEdit && !archived ? (
                <Button variant="outline" className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog('edit')}>
                  <Pencil aria-hidden />
                  Edit
                </Button>
              ) : null}
              {canEdit ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-9 rounded-full text-muted-foreground" aria-label="More actions">
                      <MoreHorizontal aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    {archived ? (
                      <>
                        <DropdownMenuItem disabled={archive.isPending} onSelect={() => void setArchived(false)}>
                          Restore
                        </DropdownMenuItem>
                        {canDelete ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}>
                              Delete for good...
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <DropdownMenuItem onSelect={() => setDialog('rebase')}>Update base year figures...</DropdownMenuItem>
                        {target.kind === 'intensity' ? (
                          <DropdownMenuItem onSelect={() => setDialog('metrics')}>Business metrics...</DropdownMenuItem>
                        ) : null}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={archive.isPending} onSelect={() => void setArchived(true)}>
                          Archive
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </>
          }
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
          <TargetStatusPill status={progress.status} />
          <span>{coverageText(target)}</span>
          <span aria-hidden>·</span>
          <span>{goalText(target)}</span>
          {target.preset !== 'custom' ? (
            <>
              <span aria-hidden>·</span>
              <span>{PRESET_INFO[target.preset].label}</span>
            </>
          ) : null}
        </div>

        {archived ? (
          <Notice icon={<Info className="size-4 text-muted-foreground" aria-hidden />}>
            Archived{target.archivedBy ? ` by ${target.archivedBy.name}` : ''}. It no longer shows on the dashboard; restore it to change it.
          </Notice>
        ) : null}

        {progress.base.changed && !archived ? (
          <Notice tone="amber" icon={<TriangleAlert className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />}>
            <span>
              The {target.baseYear} figures changed since the target was set: {tonnesText(progress.base.kg)} t CO2e kept, {tonnesText(progress.base.currentKg)} t
              in verified entries now
              {target.kind === 'intensity' && progress.base.metricValue !== progress.base.currentMetricValue && target.metric
                ? `, and ${target.metric.name} changed`
                : ''}
              . Progress is still measured against the kept figures.
            </span>
            {canEdit ? (
              <Button size="sm" className="shrink-0 rounded-full" onClick={() => setDialog('rebase')}>
                Review the change
              </Button>
            ) : null}
          </Notice>
        ) : null}

        <KeyFigures target={target} />

        <Overview target={target} thisYear={thisYear} />

        <PlanSection target={target} thisYear={thisYear} />

        {missingMetricYears.length ? (
          <Notice icon={<Info className="size-4 text-muted-foreground" aria-hidden />}>
            <span>
              {target.metric?.name ?? 'The business metric'} is missing for {missingMetricYears.join(', ')}, so{' '}
              {missingMetricYears.length === 1 ? 'that year has' : 'those years have'} no intensity yet.
            </span>
            {canEdit && !archived ? (
              <Button size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => setDialog('metrics')}>
                Enter {target.metric?.name ?? 'values'}
              </Button>
            ) : null}
          </Notice>
        ) : null}

        <div className="grid min-w-0 gap-5 lg:grid-cols-2">
          {progress.estimate ? <ThisYear target={target} /> : null}
          <Trend target={target} thisYear={thisYear} />
          <DataGaps target={target} />
          {target.milestones.length ? <Milestones target={target} /> : null}
          {target.notes ? (
            <Section title="Notes">
              <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{target.notes}</p>
            </Section>
          ) : null}
        </div>

        <p className="text-xs text-muted-foreground">
          Set {target.createdBy ? `by ${target.createdBy.name} ` : ''}on {dateText(target.createdAt.slice(0, 10))}
          {target.updatedAt !== target.createdAt && target.updatedBy ? ` · last changed by ${target.updatedBy.name} on ${dateText(target.updatedAt.slice(0, 10))}` : ''}
        </p>
      </PageBody>

      {dialog === 'edit' && query.data ? (
        <TargetDialog companyId={company.id} target={target} metrics={query.data.metrics} thisYear={thisYear} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'rebase' ? <RebaseDialog companyId={company.id} target={target} onClose={() => setDialog(null)} /> : null}
      {dialog === 'delete' ? (
        <DeleteTargetDialog
          companyId={company.id}
          target={target}
          onClose={() => setDialog(null)}
          onDeleted={() => void navigate({ to: '/reduction/targets' })}
        />
      ) : null}
      {dialog === 'metrics' && query.data ? (
        <MetricsDialog
          companyId={company.id}
          metrics={query.data.metrics}
          thisYear={thisYear}
          firstYear={Math.min(target.baseYear, thisYear - 5)}
          initialMetricId={target.metric?.id}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  )
}

function Notice({ tone, icon, children }: { tone?: 'amber'; icon: ReactNode; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between',
        tone === 'amber' && 'border-amber-300/70 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100',
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  )
}

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-3 rounded-xl border p-4', className)} aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function KeyFigures({ target }: { target: Target }) {
  const { progress } = target
  const latest = progress.latest
  const share = latest ? progressShare(latest.reductionPercent, target.reductionPercent) : 0
  const figure = (label: string, value: ReactNode, note?: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
      {note ? <dd className="text-xs text-muted-foreground">{note}</dd> : null}
    </div>
  )
  const unit = <span className="ml-1 text-sm font-normal text-muted-foreground">{target.kind === 'intensity' && target.metric ? `t / ${target.metric.unit}` : 't'}</span>
  return (
    <dl className="grid gap-6 rounded-xl border p-5 sm:grid-cols-2 lg:grid-cols-4">
      {figure(
        `Base year ${target.baseYear}`,
        <>
          {tonnesText(progress.base.value)}
          {unit}
        </>,
        target.kind === 'intensity' && target.metric
          ? `${tonnesText(progress.base.kg)} t over ${progress.base.metricValue?.toLocaleString('en')} ${target.metric.unit}`
          : `${progress.base.entries} verified ${progress.base.entries === 1 ? 'entry' : 'entries'}`,
      )}
      {figure(
        latest ? `Latest complete year ${latest.year}` : 'Latest complete year',
        latest ? (
          <>
            {tonnesText(latest.value)}
            {unit}
          </>
        ) : (
          <span className="text-base font-normal text-muted-foreground">Not yet</span>
        ),
        latest ? reductionText(latest.reductionPercent) : `After ${target.baseYear}, with verified figures`,
      )}
      {figure(
        `Target ${target.targetYear}`,
        <>
          {tonnesText(progress.targetValue)}
          {unit}
        </>,
        `${formatPercent(target.reductionPercent)} less than ${target.baseYear}`,
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <dt className="text-sm text-muted-foreground">Progress</dt>
        <dd className="text-2xl font-semibold tracking-tight tabular-nums">{latest ? `${Math.round(share * 100)}%` : '–'}</dd>
        <dd className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          <div
            className={cn(
              'h-full rounded-full',
              progress.status === 'behind' || progress.status === 'missed' ? 'bg-red-500 dark:bg-red-400' : 'bg-emerald-600 dark:bg-emerald-400',
            )}
            style={{ width: `${share * 100}%` }}
          />
        </dd>
        <dd className="text-xs text-muted-foreground">of the reduction reached</dd>
      </div>
    </dl>
  )
}

function Overview({ target, thisYear }: { target: Target; thisYear: number }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const { progress } = target
  const estimate = progress.estimate?.value != null ? progress.estimate : null
  const trend = progress.trend.line
  const fittedTo = progress.trend.used.at(-1) ?? 0
  const lastYear = Math.max(target.targetYear, thisYear - 1, estimate?.year ?? 0)
  const rows = Array.from({ length: lastYear - target.baseYear + 1 }, (_, index) => target.baseYear + index).map((year) => ({
    year,
    figures: progress.years.find((item) => item.year === year),
    planned: progress.base.value * (1 - plannedPercent(target, year) / 100),
    trend: trend?.points.find((point) => point.year === year),
  }))
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border p-4 md:p-5" aria-labelledby="target-overview">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="target-overview" className="font-semibold">
            Over the years
          </h3>
          <p className="text-sm text-muted-foreground">Verified {valueUnit(target)} of each complete year against the target path</p>
        </div>
        <div className="flex rounded-full border p-0.5" role="group" aria-label="View">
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
      </div>
      {view === 'chart' ? (
        <>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
            <li className="flex items-center gap-2">
              <span className={cn('size-2.5 rounded-sm', ACTUAL_SWATCH)} aria-hidden />
              Verified emissions
            </li>
            <li className="flex items-center gap-2">
              <span className={cn('h-0.5 w-3.5 rounded-full', PATH_SWATCH)} aria-hidden />
              Target path{target.milestones.length ? ' (dots: milestones and target)' : ''}
            </li>
            {progress.estimate?.value != null ? (
              <li className="flex items-center gap-2">
                <span className={cn('size-2.5 rounded-sm', ESTIMATE_SWATCH)} aria-hidden />
                Estimate for {progress.estimate.year}
              </li>
            ) : null}
            {progress.trend.line ? (
              <li className="flex items-center gap-2">
                <span className={cn('w-3.5', TREND_SWATCH)} aria-hidden />
                Trend (shaded: likely range)
              </li>
            ) : null}
          </ul>
          <TargetChart target={target} thisYear={thisYear} />
        </>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Year</TableHead>
                <TableHead className="text-right">Verified ({valueUnit(target)})</TableHead>
                <TableHead className="text-right">Target path</TableHead>
                <TableHead className="text-right">Against {target.baseYear}</TableHead>
                <TableHead>On the path</TableHead>
                {trend ? <TableHead className="text-right">Trend (likely range)</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody className="tabular-nums">
              {rows.map(({ year, figures, planned, trend: point }) => (
                <TableRow key={year}>
                  <TableCell>
                    {year}
                    {year === target.baseYear ? <span className="ml-1 text-xs text-muted-foreground">base</span> : null}
                    {year === target.targetYear ? <span className="ml-1 text-xs text-muted-foreground">target</span> : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {figures?.value != null ? (
                      tonnesText(figures.value)
                    ) : estimate?.year === year ? (
                      <span className="text-muted-foreground">{tonnesText(estimate.value!)} estimate</span>
                    ) : year >= thisYear ? (
                      ''
                    ) : (
                      <span className="text-muted-foreground">No figures</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">{tonnesText(planned)}</TableCell>
                  <TableCell className="text-right">
                    {figures?.reductionPercent != null && year !== target.baseYear ? reductionText(figures.reductionPercent) : ''}
                  </TableCell>
                  <TableCell>
                    {figures?.onTrack === true ? (
                      <span className="inline-flex items-center gap-1">
                        <CircleCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
                        Yes
                      </span>
                    ) : figures?.onTrack === false ? (
                      'Above it'
                    ) : (
                      ''
                    )}
                    {figures?.gaps.length ? <span className="ml-1 text-xs text-amber-800 dark:text-amber-300">(data gaps)</span> : null}
                  </TableCell>
                  {trend ? (
                    <TableCell className="text-right">
                      {point ? (
                        <>
                          {tonnesText(point.value)}
                          {year >= fittedTo ? <span className="ml-1 text-xs text-muted-foreground">({rangeText(point)})</span> : null}
                        </>
                      ) : (
                        ''
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}

/** "Within the path" / "Above the path": icon + label, never colour alone */
function PathVerdict({ within, children }: { within: boolean; children: ReactNode }) {
  const Icon = within ? CircleCheck : TrendingUp
  return (
    <span className="inline-flex items-start gap-1.5">
      <Icon className={cn('mt-0.5 size-4 shrink-0', within ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400')} aria-hidden />
      <span>{children}</span>
    </span>
  )
}

/** This year so far (absolute targets: against the same months of last year) and the estimate for the whole year */
function ThisYear({ target }: { target: Target }) {
  const { soFar } = target.progress
  const estimate = target.progress.estimate!
  const unit = valueUnit(target)
  const change = soFar?.previousKg ? ((soFar.kg - soFar.previousKg) / soFar.previousKg) * 100 : null
  return (
    <Section title={`${estimate.year} so far`}>
      <p className="text-sm">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{tonnesText(estimate.soFarKg)}</span>
        <span className="ml-1 text-muted-foreground">t CO2e verified, {monthsText(estimate.months)}</span>
      </p>
      {change !== null ? (
        <p className="text-sm">
          <span className="font-medium" style={{ color: change <= 0 ? 'var(--delta-good)' : 'var(--delta-bad)' }}>
            {change <= 0 ? `${formatPercent(-change)} lower` : `${formatPercent(change)} higher`}
          </span>{' '}
          <span className="text-muted-foreground">
            than {monthsText(estimate.months)} {estimate.year - 1}
          </span>
        </p>
      ) : null}

      <div className="flex flex-col gap-1.5 border-t pt-3 text-sm">
        <p className="flex items-center gap-1 font-medium">
          Estimate for the whole of {estimate.year}
          <InfoTip label="About the estimate">
            The verified months so far, plus {estimate.year - 1}&apos;s other months changed by the same share as these months
            against the same months of {estimate.year - 1}. So a slow or busy season counts the same way it did last year. It
            changes as more months are verified.
          </InfoTip>
        </p>
        {estimate.value !== null ? (
          <>
            <p>
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{tonnesText(estimate.value)}</span>
              <span className="ml-1 text-muted-foreground">{unit}</span>
            </p>
            <PathVerdict within={estimate.onTrack === true}>
              {estimate.onTrack ? 'Within' : 'Above'} the path&apos;s {tonnesText(estimate.plannedValue)} {unit} for {estimate.year}
            </PathVerdict>
          </>
        ) : estimate.problem === 'metric_missing' ? (
          <p className="text-muted-foreground">
            Enter {target.metric?.name ?? 'the business metric'} for {estimate.year} to see an estimate per {target.metric?.unit ?? 'unit'}.
          </p>
        ) : (
          <p className="text-muted-foreground">
            Not yet: {estimate.year - 1} doesn&apos;t have verified figures for all of these months, so there&apos;s nothing like for like
            to build on.
          </p>
        )}
      </div>

      {soFar?.pending ? (
        <p className="text-xs text-muted-foreground">
          {soFar.pending} pending {soFar.pending === 1 ? 'entry is' : 'entries are'} left out until verified.
        </p>
      ) : null}
    </Section>
  )
}

/** "2022, 2023 and 2025" */
function yearsText(years: readonly number[]) {
  return years.length > 1 ? `${years.slice(0, -1).join(', ')} and ${years.at(-1)}` : String(years[0] ?? '')
}

/** The trend of the complete years (a steady rate), and what it says about the target */
function Trend({ target, thisYear }: { target: Target; thisYear: number }) {
  const { trend, targetValue } = target.progress
  const { line } = trend
  const unit = valueUnit(target)
  const leftOut = trend.leftOut.length ? (
    <p className="text-xs text-muted-foreground">
      Left out because of data gaps: {yearsText(trend.leftOut)}.
    </p>
  ) : null

  if (!line) {
    return (
      <Section title="Trend">
        <p className="text-sm text-muted-foreground">
          A trend shows once there are {TREND_MIN_YEARS} complete years without data gaps from {target.baseYear} on. There{' '}
          {trend.used.length === 1 ? 'is 1' : `are ${trend.used.length}`} so far.
        </p>
        {leftOut}
      </Section>
    )
  }

  const perYear = Math.abs(line.yearlyPercent)
  const outlook = line.outlook
  return (
    <Section title="Trend">
      <p className="text-sm">
        Through {yearsText(trend.used)}:{' '}
        <span className="font-medium">
          {perYear < 0.05 ? 'about the same each year' : `about ${formatPercent(perYear)} ${line.yearlyPercent < 0 ? 'less' : 'more'} each year`}
        </span>
        .
      </p>
      {line.atTarget ? (
        <div className="flex flex-col gap-1.5 border-t pt-3 text-sm">
          <p className="flex items-center gap-1 font-medium">
            In {target.targetYear}, if it carries on
            <InfoTip label="About the trend">
              The verified complete years carried on at their steady rate of change (the same percentage each year). The likely
              range is where 8 in 10 such projections would land if the coming years vary as much as the past ones did. With few
              years it&apos;s wide on purpose. It doesn&apos;t know about plans that haven&apos;t happened yet.
            </InfoTip>
          </p>
          <p>
            <span className="text-2xl font-semibold tracking-tight tabular-nums">{tonnesText(line.atTarget.value)}</span>
            <span className="ml-1 text-muted-foreground">
              {unit}, likely {rangeText(line.atTarget)}; the target is {tonnesText(targetValue)}
            </span>
          </p>
          {outlook === 'reaches' ? (
            <PathVerdict within>
              {line.reachYear !== null && line.reachYear <= thisYear
                ? 'At this pace it stays below the target'
                : `At this pace the target is reached${line.reachYear ? ` around ${line.reachYear}` : ''}`}
              , even at the top of the range
            </PathVerdict>
          ) : outlook === 'misses' ? (
            <PathVerdict within={false}>
              At this pace the target is missed, even at the bottom of the range
              {line.reachYear ? `; the line meets it around ${line.reachYear}` : "; the line doesn't come down far enough"}
            </PathVerdict>
          ) : (
            <span className="inline-flex items-start gap-1.5">
              <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                Too close to call: the likely range includes the target
                {line.reachYear ? `; the line meets it around ${line.reachYear}` : ''}
              </span>
            </span>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">The target year has passed, so there&apos;s nothing left to project.</p>
      )}
      {leftOut}
    </Section>
  )
}

function DataGaps({ target }: { target: Target }) {
  const years = target.progress.years.filter((year) => year.gaps.length > 0 || year.pending > 0)
  return (
    <Section title="Data gaps">
      {years.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Every complete year has verified entries for at least as many months of each source as {target.baseYear}, and nothing is pending.
        </p>
      ) : (
        <ul className="flex flex-col gap-3 text-sm">
          {years.map((year) => (
            <li key={year.year} className="flex flex-col gap-1">
              <span className="flex items-center justify-between gap-2">
                <span className="font-medium">{year.year}</span>
                <Link to="/emissions" search={{ year: year.year }} className="text-xs text-muted-foreground underline-offset-2 hover:underline">
                  View entries
                </Link>
              </span>
              {year.gaps.length ? (
                <span className="text-muted-foreground">
                  Fewer months than in {target.baseYear}: {year.gaps.map(gapText).join('; ')}
                  {year.moreGaps ? `; and ${year.moreGaps} more` : ''}. The year may look lower than it was.
                </span>
              ) : null}
              {year.pending ? (
                <span className="text-muted-foreground">
                  {year.pending} pending {year.pending === 1 ? 'entry is' : 'entries are'} left out until verified.
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function Milestones({ target }: { target: Target }) {
  const { progress } = target
  return (
    <Section title="Milestones">
      <ul className="divide-y text-sm">
        {sortedMilestones(target.milestones).map((milestone) => {
          const year = progress.years.find((item) => item.year === milestone.year)
          const reached = year?.reductionPercent != null ? year.reductionPercent >= milestone.reductionPercent - 0.05 : null
          return (
            <li key={milestone.year} className="flex items-center justify-between gap-3 py-2">
              <span>
                <span className="font-medium">{milestone.year}</span>
                <span className="ml-2 text-muted-foreground">
                  {formatPercent(milestone.reductionPercent)} less · {valueText(target, progress.base.value * (1 - milestone.reductionPercent / 100))}
                </span>
              </span>
              <span className="text-xs text-muted-foreground">{reached === null ? 'Not yet' : reached ? 'Reached' : 'Not reached'}</span>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}
