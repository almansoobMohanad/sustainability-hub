import { TARGET_STATUS_LABELS, formatPercent, progressShare, type TargetStatus } from '@hub/shared/targets'
import { cn } from '@hub/ui/lib/utils'
import { TARGET_STATUS_STYLE, reductionText } from './format'
import type { Target } from './queries'

/* Small pieces the targets list, the target page and the dashboard share */

export function TargetStatusPill({ status, className }: { status: TargetStatus; className?: string }) {
  const style = TARGET_STATUS_STYLE[status]
  const Icon = style.icon
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        style.pill,
        className,
      )}
    >
      <Icon className={cn('size-3.5', style.iconClass)} strokeWidth={2.5} aria-hidden />
      {TARGET_STATUS_LABELS[status]}
    </span>
  )
}

/**
 * How far towards the target's reduction the latest complete year got: a thin
 * bar plus the figures as text (the bar itself is hidden from screen readers).
 */
export function TargetProgressBar({ target, className }: { target: Target; className?: string }) {
  const { latest } = target.progress
  if (!latest) {
    // An intensity target can have the emissions but not yet the business figure to divide them by
    const withoutMetric =
      target.kind === 'intensity'
        ? target.progress.years.find((year) => year.year > target.baseYear && year.entries > 0 && year.metricValue === null)
        : undefined
    return (
      <p className={cn('text-sm text-muted-foreground', className)}>
        {withoutMetric
          ? `Progress shows once ${target.metric?.name ?? 'the business metric'} for ${withoutMetric.year} is entered.`
          : `Progress shows once a complete year after ${target.baseYear} has verified figures.`}
      </p>
    )
  }
  const share = progressShare(latest.reductionPercent, target.reductionPercent)
  // A year with less data than the base year can look better than it was: say so next to the figure
  const gaps = target.progress.years.find((year) => year.year === latest.year)?.gaps.length ?? 0
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
        <div
          className={cn(
            'h-full rounded-full',
            target.progress.status === 'behind' || target.progress.status === 'missed' ? 'bg-red-500 dark:bg-red-400' : 'bg-emerald-600 dark:bg-emerald-400',
          )}
          style={{ width: `${Math.max(share * 100, share > 0 ? 2 : 0)}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{reductionText(latest.reductionPercent)}</span> in {latest.year} · aim{' '}
        {formatPercent(target.reductionPercent)} less by {target.targetYear}
        {gaps ? <span className="text-amber-800 dark:text-amber-300"> · with data gaps</span> : null}
      </p>
    </div>
  )
}
