import { and, eq, inArray, sql, type Database } from '@hub/db'
import { emissionEntries, emissionSources } from '@hub/db/schema'
import {
  estimateYear,
  fitTrend,
  plannedPercent,
  targetStatus,
  trendAt,
  trendOutlook,
  trendReachYear,
  trendYearlyPercent,
  type TargetKind,
  type TargetPath,
  type TargetScope,
  type TargetStatus,
  type TrendOutlook,
} from '@hub/shared/targets'
import type { Transaction } from '../reports/report-history'

/*
  The figures behind targets, from the company's VERIFIED entries only (a
  target is judged on checked data; pending entries are counted separately so
  the page can say what's left out). Rejected entries never count.

  ONE grouped query per request: year x scope x source, with the months that
  have verified entries as a bit mask (bit 0 = January). That's a few rows per
  source and year, whatever the number of entries, and it's enough for:
    - each year's emissions of any set of scopes (a target's scopes)
    - data gaps: a source that had entries in N months of the base year but
      fewer in a later year (so missing data doesn't look like a reduction)
    - "this year so far" against the same months of last year
  The company + period index serves the date range.
*/

type SourceYear = { kg: number; entries: number; pending: number; months: number }
type YearFigures = Map<TargetScope, Map<string, SourceYear>>
type MonthFigures = { kg: number[]; entries: number[]; pending: number }
export type CompanyFigures = {
  years: Map<number, YearFigures>
  /** This year and last year by month and scope (for "this year so far") */
  months: Map<number, Map<TargetScope, MonthFigures>>
  sourceNames: Map<string, { name: string; category: string }>
}

const bitCount = (mask: number) => {
  let count = 0
  for (let value = mask; value; value &= value - 1) count++
  return count
}

/**
 * Verified figures from `fromYear` on (and pending counts), this year and last
 * year by month, and the names of the sources involved. Two grouped queries.
 */
export async function companyFigures(
  db: Database | Transaction,
  companyId: string,
  fromYear: number,
  thisYear: number,
): Promise<CompanyFigures> {
  const status = emissionEntries.status
  const company = eq(emissionEntries.organizationId, companyId)
  const notRejected = sql`${status} <> 'rejected'`
  const monthly = db
    .select({
      year: emissionEntries.reportingYear,
      month: sql<number>`extract(month from ${emissionEntries.periodStart})::int`.mapWith(Number),
      scope: emissionEntries.scope,
      kg: sql<number>`coalesce(sum(${emissionEntries.co2eKg}) filter (where ${status} = 'verified'), 0)`.mapWith(Number),
      entries: sql<number>`count(*) filter (where ${status} = 'verified')`.mapWith(Number),
      pending: sql<number>`count(*) filter (where ${status} = 'pending')`.mapWith(Number),
    })
    .from(emissionEntries)
    .where(
      and(
        company,
        sql`${emissionEntries.periodStart} >= ${`${thisYear - 1}-01-01`}::date`,
        sql`${emissionEntries.periodStart} < ${`${thisYear + 1}-01-01`}::date`,
        notRejected,
      ),
    )
    .groupBy(emissionEntries.reportingYear, sql`2`, emissionEntries.scope)
  const bySource = db
    .select({
      year: emissionEntries.reportingYear,
      scope: emissionEntries.scope,
      sourceId: emissionEntries.sourceId,
      kg: sql<number>`coalesce(sum(${emissionEntries.co2eKg}) filter (where ${status} = 'verified'), 0)`.mapWith(Number),
      entries: sql<number>`count(*) filter (where ${status} = 'verified')`.mapWith(Number),
      pending: sql<number>`count(*) filter (where ${status} = 'pending')`.mapWith(Number),
      months: sql<number>`coalesce(bit_or(1 << (extract(month from ${emissionEntries.periodStart})::int - 1)) filter (where ${status} = 'verified'), 0)`.mapWith(
        Number,
      ),
    })
    .from(emissionEntries)
    .where(and(company, sql`${emissionEntries.periodStart} >= ${`${fromYear}-01-01`}::date`, notRejected))
    .groupBy(emissionEntries.reportingYear, emissionEntries.scope, emissionEntries.sourceId)
  const [rows, monthRows] = await Promise.all([bySource, monthly])

  const months = new Map<number, Map<TargetScope, MonthFigures>>()
  for (const row of monthRows) {
    let year = months.get(row.year)
    if (!year) months.set(row.year, (year = new Map()))
    let scope = year.get(row.scope as TargetScope)
    if (!scope) year.set(row.scope as TargetScope, (scope = { kg: new Array(12).fill(0), entries: new Array(12).fill(0), pending: 0 }))
    scope.kg[row.month - 1] += row.kg
    scope.entries[row.month - 1] += row.entries
    scope.pending += row.pending
  }

  const years = new Map<number, YearFigures>()
  for (const row of rows) {
    const scope = row.scope as TargetScope
    let year = years.get(row.year)
    if (!year) years.set(row.year, (year = new Map()))
    let sources = year.get(scope)
    if (!sources) year.set(scope, (sources = new Map()))
    sources.set(row.sourceId, { kg: row.kg, entries: row.entries, pending: row.pending, months: row.months })
  }

  const ids = [...new Set(rows.map((row) => row.sourceId))]
  const sourceNames = new Map(
    ids.length
      ? (
          await db
            .select({ id: emissionSources.id, name: emissionSources.name, category: emissionSources.category })
            .from(emissionSources)
            .where(inArray(emissionSources.id, ids))
        ).map((source) => [source.id, { name: source.name, category: source.category }])
      : [],
  )
  return { years, months, sourceNames }
}

/** One year of a set of scopes: verified kg, entries, pending entries and each source's verified months */
export function scopesYear(figures: CompanyFigures, year: number, scopes: readonly TargetScope[]) {
  let kg = 0
  let entries = 0
  let pending = 0
  let months = 0
  const sources = new Map<string, number>()
  for (const scope of scopes) {
    for (const [sourceId, source] of figures.years.get(year)?.get(scope) ?? []) {
      kg += source.kg
      entries += source.entries
      pending += source.pending
      months |= source.months
      if (source.entries > 0) sources.set(sourceId, source.months)
    }
  }
  return { kg, entries, pending, months, sources }
}

/** One year of a set of scopes by month (this year and last year only) */
function monthsOf(figures: CompanyFigures, year: number, scopes: readonly TargetScope[]) {
  const kg = new Array<number>(12).fill(0)
  const entries = new Array<number>(12).fill(0)
  let pending = 0
  for (const scope of scopes) {
    const months = figures.months.get(year)?.get(scope)
    if (!months) continue
    for (let month = 0; month < 12; month++) {
      kg[month] += months.kg[month]!
      entries[month] += months.entries[month]!
    }
    pending += months.pending
  }
  return { kg, entries, pending }
}

/** Years before this one with verified entries of these scopes (for choosing a base year) */
export function baseYearOptions(figures: CompanyFigures, scopes: readonly TargetScope[], thisYear: number) {
  return [...figures.years.keys()]
    .filter((year) => year < thisYear)
    .map((year) => {
      const { kg, entries, pending } = scopesYear(figures, year, scopes)
      return { year, kg, entries, pending }
    })
    .filter((option) => option.entries > 0 && option.kg > 0)
    .sort((a, b) => b.year - a.year)
}

export type TargetFiguresInput = TargetPath & {
  scopes: TargetScope[]
  kind: TargetKind
  baseKg: number
  baseMetricValue: number | null
}

export type DataGap = { sourceId: string; name: string; category: string; months: number; baseMonths: number }

export type YearProgress = {
  year: number
  kg: number
  entries: number
  pending: number
  /** An intensity target's metric value that year (null: not entered) */
  metricValue: number | null
  /** kg (absolute) or kg per metric unit (intensity); null when it can't be worked out */
  value: number | null
  /** % lower than the base year (negative = higher) */
  reductionPercent: number | null
  plannedPercent: number
  plannedValue: number
  onTrack: boolean | null
  /** Sources with fewer months of verified data than in the base year */
  gaps: DataGap[]
  moreGaps: number
}

export type TargetProgress = {
  base: {
    /** As copied when the base was set */
    kg: number
    metricValue: number | null
    value: number
    /** The base year's figures now; differ when entries were corrected, added or verified since */
    currentKg: number
    currentMetricValue: number | null
    entries: number
    pending: number
    changed: boolean
  }
  targetValue: number
  /** The complete years from the base year to last year */
  years: YearProgress[]
  latest: { year: number; value: number; reductionPercent: number } | null
  status: TargetStatus
  /** This year's months with verified data against the same months of last year (absolute targets only) */
  soFar: {
    year: number
    /** The months with verified data, 0-based, in order */
    months: number[]
    kg: number
    pending: number
    /** Last year's same months; null unless last year has verified data in each of them */
    previousKg: number | null
    /** The path's value for this whole year */
    plannedValue: number
  } | null
  /**
   * This year's whole-year estimate (null: no verified entries this year yet).
   * `problem` says why there is no figure: last year lacks some of this year's
   * months, or (intensity) this year's business metric isn't entered.
   */
  estimate: {
    year: number
    months: number[]
    soFarKg: number
    /** Estimated kg for the whole year */
    kg: number | null
    /** kg, or kg per metric unit */
    value: number | null
    plannedValue: number
    reductionPercent: number | null
    onTrack: boolean | null
    problem: 'not_comparable' | 'metric_missing' | null
  } | null
  /** A steady rate of change through the complete years without data gaps */
  trend: {
    /** The complete years the line is fitted on */
    used: number[]
    /** Complete years left out because of data gaps */
    leftOut: number[]
    /** Null with fewer than TREND_MIN_YEARS used years */
    line: {
      /** The steady change per year, in percent (negative = falling) */
      yearlyPercent: number
      /** From the first used year to the chart's end (the target year, or last year if later) */
      points: { year: number; value: number; low: number; high: number }[]
      /** Null once the target year has passed */
      atTarget: { value: number; low: number; high: number } | null
      outlook: TrendOutlook | null
      /** The first year from this one in which the line meets the target */
      reachYear: number | null
    } | null
  }
}

const GAPS_SHOWN = 10

/** Whether two stored figures differ by more than numeric noise */
const differs = (a: number | null, b: number | null) =>
  a === null || b === null ? a !== b : Math.abs(a - b) > Math.max(0.0005, Math.abs(a) * 1e-9)

/**
 * A target's progress: each complete year from the base year to last year
 * against the path, data gaps, where it stands, and this year so far.
 * `metricValues`: the target's business metric by year (intensity only).
 */
export function targetProgress(
  target: TargetFiguresInput,
  figures: CompanyFigures,
  metricValues: Map<number, number>,
  thisYear: number,
): TargetProgress {
  const intensity = target.kind === 'intensity'
  const baseValue = intensity ? target.baseKg / (target.baseMetricValue ?? 1) : target.baseKg
  const valueAt = (percent: number) => baseValue * (1 - percent / 100)

  const base = scopesYear(figures, target.baseYear, target.scopes)
  const currentMetricValue = intensity ? (metricValues.get(target.baseYear) ?? null) : null

  const years: YearProgress[] = []
  for (let year = target.baseYear; year < thisYear; year++) {
    const figuresOfYear = scopesYear(figures, year, target.scopes)
    const metricValue = intensity ? (metricValues.get(year) ?? null) : null
    const hasData = figuresOfYear.entries > 0
    const value = !hasData ? null : intensity ? (metricValue ? figuresOfYear.kg / metricValue : null) : figuresOfYear.kg
    const planned = plannedPercent(target, year)
    const reductionPercent = value === null ? null : (1 - value / baseValue) * 100

    const gaps: DataGap[] = []
    if (year > target.baseYear) {
      for (const [sourceId, baseMonths] of base.sources) {
        const months = figuresOfYear.sources.get(sourceId) ?? 0
        if (bitCount(months) < bitCount(baseMonths)) {
          const source = figures.sourceNames.get(sourceId)
          gaps.push({
            sourceId,
            name: source?.name ?? 'A source',
            category: source?.category ?? '',
            months: bitCount(months),
            baseMonths: bitCount(baseMonths),
          })
        }
      }
      // The biggest holes first
      gaps.sort((a, b) => a.months - a.baseMonths - (b.months - b.baseMonths) || a.name.localeCompare(b.name))
    }

    years.push({
      year,
      kg: figuresOfYear.kg,
      entries: figuresOfYear.entries,
      pending: figuresOfYear.pending,
      metricValue,
      value,
      reductionPercent,
      plannedPercent: planned,
      plannedValue: valueAt(planned),
      onTrack: reductionPercent === null || year === target.baseYear ? null : reductionPercent >= planned - 0.05,
      gaps: gaps.slice(0, GAPS_SHOWN),
      moreGaps: Math.max(0, gaps.length - GAPS_SHOWN),
    })
  }

  const latestYear = years.findLast((year) => year.year > target.baseYear && year.value !== null && year.reductionPercent !== null)
  const latest = latestYear ? { year: latestYear.year, value: latestYear.value!, reductionPercent: latestYear.reductionPercent! } : null

  let soFar: TargetProgress['soFar'] = null
  if (!intensity && thisYear > target.baseYear) {
    const now = monthsOf(figures, thisYear, target.scopes)
    const withData = now.entries.flatMap((count, month) => (count > 0 ? [month] : []))
    if (withData.length > 0) {
      const previous = monthsOf(figures, thisYear - 1, target.scopes)
      // Like for like: last year must have verified data in every month this year has
      const comparable = withData.every((month) => previous.entries[month]! > 0)
      soFar = {
        year: thisYear,
        months: withData,
        kg: withData.reduce((sum, month) => sum + now.kg[month]!, 0),
        pending: now.pending,
        previousKg: comparable ? withData.reduce((sum, month) => sum + previous.kg[month]!, 0) : null,
        plannedValue: valueAt(plannedPercent(target, thisYear)),
      }
    }
  }

  // This year's estimate, for both kinds: kg first, then divided by this year's metric
  let estimate: TargetProgress['estimate'] = null
  if (thisYear > target.baseYear) {
    const now = monthsOf(figures, thisYear, target.scopes)
    const withData = now.entries.flatMap((count, month) => (count > 0 ? [month] : []))
    if (withData.length > 0) {
      const previous = monthsOf(figures, thisYear - 1, target.scopes)
      const soFarKg = withData.reduce((sum, month) => sum + now.kg[month]!, 0)
      const comparable = withData.every((month) => previous.entries[month]! > 0)
      const kg = comparable
        ? estimateYear({
            soFarKg,
            sameMonthsLastYearKg: withData.reduce((sum, month) => sum + previous.kg[month]!, 0),
            lastYearKg: scopesYear(figures, thisYear - 1, target.scopes).kg,
          })
        : null
      const metricValue = intensity ? (metricValues.get(thisYear) ?? null) : null
      const value = kg === null ? null : intensity ? (metricValue ? kg / metricValue : null) : kg
      const planned = plannedPercent(target, thisYear)
      const reductionPercent = value === null ? null : (1 - value / baseValue) * 100
      estimate = {
        year: thisYear,
        months: withData,
        soFarKg,
        kg,
        value,
        plannedValue: valueAt(planned),
        reductionPercent,
        onTrack: reductionPercent === null ? null : reductionPercent >= planned - 0.05,
        problem: kg === null ? 'not_comparable' : value === null ? 'metric_missing' : null,
      }
    }
  }

  // The trend: complete years with a value, leaving out years with data gaps (they would look lower than they were)
  const withValue = years.filter((year) => year.value !== null)
  const used = withValue.filter((year) => year.gaps.length === 0)
  const fit = fitTrend(used.map((year) => ({ year: year.year, value: year.value! })))
  const targetValue = valueAt(target.reductionPercent)
  const chartEnd = Math.max(target.targetYear, thisYear - 1)
  const targetAhead = target.targetYear >= thisYear
  const atTarget = fit && targetAhead ? trendAt(fit, target.targetYear) : null
  const trend: TargetProgress['trend'] = {
    used: used.map((year) => year.year),
    leftOut: withValue.filter((year) => year.gaps.length > 0).map((year) => year.year),
    line: fit
      ? {
          yearlyPercent: trendYearlyPercent(fit),
          points: Array.from({ length: chartEnd - used[0]!.year + 1 }, (_, index) => {
            const year = used[0]!.year + index
            return { year, ...trendAt(fit, year) }
          }),
          atTarget,
          outlook: atTarget ? trendOutlook(atTarget, targetValue) : null,
          reachYear: targetAhead ? trendReachYear(fit, targetValue, thisYear) : null,
        }
      : null,
  }

  return {
    base: {
      kg: target.baseKg,
      metricValue: target.baseMetricValue,
      value: baseValue,
      currentKg: base.kg,
      currentMetricValue,
      entries: base.entries,
      pending: base.pending,
      changed: differs(target.baseKg, base.kg) || (intensity && differs(target.baseMetricValue, currentMetricValue)),
    },
    targetValue,
    years,
    latest,
    status: targetStatus(target, latest),
    soFar,
    estimate,
    trend,
  }
}

/** One year's verified emissions of these scopes (a target's base year), in one small query */
export async function verifiedYear(db: Database | Transaction, companyId: string, year: number, scopes: readonly TargetScope[]) {
  const [row] = await db
    .select({
      kg: sql<number>`coalesce(sum(${emissionEntries.co2eKg}), 0)`.mapWith(Number),
      entries: sql<number>`count(*)`.mapWith(Number),
    })
    .from(emissionEntries)
    .where(
      and(
        eq(emissionEntries.organizationId, companyId),
        sql`${emissionEntries.periodStart} >= ${`${year}-01-01`}::date`,
        sql`${emissionEntries.periodStart} < ${`${year + 1}-01-01`}::date`,
        eq(emissionEntries.status, 'verified'),
        inArray(emissionEntries.scope, [...scopes]),
      ),
    )
  return { kg: row?.kg ?? 0, entries: row?.entries ?? 0 }
}
