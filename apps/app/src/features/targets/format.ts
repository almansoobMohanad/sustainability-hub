import { CircleCheck, CircleX, Flag, Hourglass, TrendingUp, type LucideIcon } from 'lucide-react'
import { KIND_LABELS, formatPercent, scopesLabel, type TargetStatus } from '@hub/shared/targets'
import { monthName } from '@/lib/format'
import type { Target } from './queries'

/* How targets read and look in the app */

/**
 * Where a target stands: always icon + label (never colour alone). Green = on
 * the path or the target reached; red = above the path or the target year
 * passed without reaching it; neutral = no complete year to judge yet. Not
 * amber: amber means "waiting for someone" everywhere in the app.
 */
export const TARGET_STATUS_STYLE: Record<TargetStatus, { icon: LucideIcon; pill: string; iconClass: string }> = {
  achieved: {
    icon: Flag,
    pill: 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  on_track: {
    icon: CircleCheck,
    pill: 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  behind: {
    icon: TrendingUp,
    pill: 'bg-red-50 text-red-900 ring-red-300/70 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-800',
    iconClass: 'text-red-600 dark:text-red-400',
  },
  missed: {
    icon: CircleX,
    pill: 'bg-red-50 text-red-900 ring-red-300/70 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-800',
    iconClass: 'text-red-600 dark:text-red-400',
  },
  no_data: {
    icon: Hourglass,
    pill: 'bg-muted text-muted-foreground ring-border',
    iconClass: 'text-muted-foreground',
  },
}

/** "t CO2e" or "t CO2e per MYR million" */
export const valueUnit = (target: Pick<Target, 'kind' | 'metric'>) =>
  target.kind === 'intensity' && target.metric ? `t CO2e per ${target.metric.unit}` : 't CO2e'

/** Tonnes with sensible precision: 1 decimal from 10, 2 from 1, else 3 significant digits */
export function tonnesText(kg: number) {
  const tonnes = kg / 1000
  const size = Math.abs(tonnes)
  if (size >= 10) return tonnes.toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  if (size >= 1) return tonnes.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (size === 0) return '0'
  return tonnes.toLocaleString('en', { maximumSignificantDigits: 3 })
}

/** A value of the target's measure with its unit: "1,234.5 t CO2e", "0.245 t CO2e per MYR million" */
export const valueText = (target: Pick<Target, 'kind' | 'metric'>, value: number) => `${tonnesText(value)} ${valueUnit(target)}`

/** "14.9% lower" / "3.2% higher" / "Same" (a reduction against the base year) */
export function reductionText(percent: number) {
  const rounded = Math.round(percent * 10) / 10
  if (rounded === 0) return 'Same as the base year'
  return rounded > 0 ? `${formatPercent(rounded)} lower` : `${formatPercent(-rounded)} higher`
}

/** "Scope 1 and 2 · Absolute" / "Scope 1, 2 and 3 · Intensity per MYR million" */
export const coverageText = (target: Pick<Target, 'scopes' | 'kind' | 'metric'>) =>
  target.kind === 'intensity' && target.metric
    ? `${scopesLabel(target.scopes)} · ${target.metric.name} intensity`
    : `${scopesLabel(target.scopes)} · ${KIND_LABELS[target.kind]}`

/** "42% less by 2030 than 2022" */
export const goalText = (target: Pick<Target, 'reductionPercent' | 'targetYear' | 'baseYear'>) =>
  `${formatPercent(target.reductionPercent)} less by ${target.targetYear} than ${target.baseYear}`

/** "Jan–Mar" (or "Jan") */
/** Months as runs: [0, 1, 2, 11] -> "Jan–Mar and Dec" */
export function monthsText(months: readonly number[]) {
  const runs: string[] = []
  for (let index = 0; index < months.length; ) {
    let end = index
    while (end + 1 < months.length && months[end + 1] === months[end]! + 1) end++
    runs.push(end === index ? monthName(months[index]!) : `${monthName(months[index]!)}–${monthName(months[end]!)}`)
    index = end + 1
  }
  return runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs.at(-1)}` : (runs[0] ?? '')
}

/** "Diesel: 1 of 3 months" */
export const gapText = (gap: { name: string; months: number; baseMonths: number }) =>
  `${gap.name}: ${gap.months} of ${gap.baseMonths} ${gap.baseMonths === 1 ? 'month' : 'months'}`

/*
  The chart's series (target-chart.tsx and its legend): neutral slate for what
  happened and where it's heading, emerald for the plan. The estimate and the
  trend share the columns' hue and differ by form (a pale dashed column, a
  dotted line with a shaded range). Written out in full so Tailwind sees them.
*/
export const ACTUAL_FILL = 'fill-slate-500 dark:fill-slate-400'
export const ACTUAL_SWATCH = 'bg-slate-500 dark:bg-slate-400'
export const PATH_STROKE = 'stroke-emerald-600 dark:stroke-emerald-400'
export const PATH_FILL = 'fill-emerald-600 dark:fill-emerald-400'
export const PATH_SWATCH = 'bg-emerald-600 dark:bg-emerald-400'
export const ESTIMATE_FILL = 'fill-slate-500/25 dark:fill-slate-400/25'
export const ESTIMATE_STROKE = 'stroke-slate-500 dark:stroke-slate-400'
export const ESTIMATE_SWATCH = 'border border-dashed border-slate-500 bg-slate-500/25 dark:border-slate-400 dark:bg-slate-400/25'
export const TREND_STROKE = 'stroke-slate-700 dark:stroke-slate-200'
export const TREND_BAND = 'fill-slate-500/15 dark:fill-slate-300/15'
export const TREND_SWATCH = 'border-t-2 border-dotted border-slate-700 dark:border-slate-200'

/** What initiatives save, in a target's plan (the plan's colour, like the path) */
export const SAVING_FILL = 'fill-emerald-600 dark:fill-emerald-400'
export const SAVING_SWATCH = 'bg-emerald-600 dark:bg-emerald-400'
export const TARGET_LINE_SWATCH = 'border-t-2 border-dashed border-emerald-600 dark:border-emerald-400'

/** "12.0–18.5" (tonnes) */
export const rangeText = (range: { low: number; high: number }) => `${tonnesText(range.low)}–${tonnesText(range.high)}`
