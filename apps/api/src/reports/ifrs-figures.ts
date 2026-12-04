import { and, eq, sql, type Database } from '@hub/db'
import { emissionEntries, emissionSources } from '@hub/db/schema'
import { GRID_ELECTRICITY_CATEGORIES } from '@hub/shared/factors'
import { financialYear } from '@hub/shared/ifrs'
import type { Fact } from '../ai/draft'
import { factorValuesFor } from '../factors/factor-values'
import { TONNES_CO2E, amountText } from '../summaries/facts'

/*
  The emissions of an IFRS report's financial year, from VERIFIED entries
  only, by the month each entry is for (its period start). Pending entries are
  counted, so the page can say how many are left out.

  Scope 2 is LOCATION-BASED, as IFRS S2 asks: grid electricity counted with the
  grid's average factor. An entry of built-in grid electricity that used the
  company's own value (often a supplier's factor) is counted again with the
  built-in factor of its year; the entry itself doesn't change. Electricity
  recorded as the company's OWN source can't be recognised: it's counted as
  recorded, and its share is shown separately.

  The facts have fixed ids, so a text can be compared with newer figures:
    P2       months with verified entries
    F1       total of the scopes reported (Scope 3 not when the relief is used)
    F2-F4    Scope 1, Scope 2 (location-based), Scope 3: only scopes with entries
    F5       Scope 2 with the company's own factors, when that differs
    F6       the part of Scope 2 from the company's own sources
    P3       the previous financial year
    F7-F10   its total and scopes (unless the report uses the relief for comparatives)
    N1, N2   Scope 3 / comparatives left out because of a relief
*/

type Scope = 1 | 2 | 3

export type PeriodTotals = {
  /** Only scopes with verified entries; Scope 2 location-based */
  scopeKg: Partial<Record<Scope, number>>
  /** Scope 2 as the entries recorded it (the company's own factors included) */
  scope2RecordedKg: number
  /** The part of Scope 2 from the company's own sources (method unknown) */
  scope2OwnSourcesKg: number
}

export type IfrsFigures = {
  start: string
  end: string
  /** "YYYY-MM" of the months with verified entries, in order */
  months: string[]
  counts: { verified: number; pending: number }
  /** null without verified entries */
  current: PeriodTotals | null
  previous: { start: string; end: string; totals: PeriodTotals } | null
}

const emptyTotals = (): PeriodTotals => ({ scopeKg: {}, scope2RecordedKg: 0, scope2OwnSourcesKg: 0 })

/** The financial year before the one from `start` to `end` */
export function previousFinancialYear(end: string) {
  return financialYear(Number(end.slice(0, 4)) - 1, Number(end.slice(5, 7)))
}

/**
 * Two grouped queries on one snapshot, whatever the number of entries (rows
 * per scope, source and unit), plus one factor lookup per year that needs a
 * built-in grid factor.
 */
export async function readIfrsFigures(
  db: Database,
  companyId: string,
  { start, end }: { start: string; end: string },
): Promise<IfrsFigures> {
  const before = previousFinancialYear(end)
  const { rows, months } = await db.transaction(
    async (tx) => {
      const ofCompany = eq(emissionEntries.organizationId, companyId)
      return {
        rows: await tx
          .select({
            current: sql<boolean>`${emissionEntries.periodStart} >= ${start}::date`,
            scope: emissionEntries.scope,
            sourceId: emissionEntries.sourceId,
            builtIn: sql<boolean>`${emissionSources.libraryCode} is not null`,
            category: emissionSources.category,
            unit: emissionEntries.unit,
            year: emissionEntries.reportingYear,
            origin: emissionEntries.factorOrigin,
            amount: sql<number>`sum(${emissionEntries.amount})`.mapWith(Number),
            kg: sql<number>`sum(${emissionEntries.co2eKg})`.mapWith(Number),
          })
          .from(emissionEntries)
          .innerJoin(emissionSources, eq(emissionSources.id, emissionEntries.sourceId))
          .where(
            and(
              ofCompany,
              eq(emissionEntries.status, 'verified'),
              sql`${emissionEntries.periodStart} >= ${before.start}::date`,
              sql`${emissionEntries.periodStart} <= ${end}::date`,
            ),
          )
          .groupBy(
            sql`1`,
            emissionEntries.scope,
            emissionEntries.sourceId,
            sql`4`,
            emissionSources.category,
            emissionEntries.unit,
            emissionEntries.reportingYear,
            emissionEntries.factorOrigin,
          ),
        months: await tx
          .select({
            month: sql<string>`to_char(${emissionEntries.periodStart}, 'YYYY-MM')`,
            verified: sql<number>`(count(*) filter (where ${emissionEntries.status} = 'verified'))::int`,
            pending: sql<number>`(count(*) filter (where ${emissionEntries.status} = 'pending'))::int`,
          })
          .from(emissionEntries)
          .where(
            and(
              ofCompany,
              sql`${emissionEntries.periodStart} >= ${start}::date`,
              sql`${emissionEntries.periodStart} <= ${end}::date`,
            ),
          )
          .groupBy(sql`1`)
          .orderBy(sql`1`),
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )

  // Built-in grid electricity on the company's own factor: the grid's built-in factor of the entry's year
  const recount = new Set(
    rows.filter(
      (row) => row.scope === 2 && row.builtIn && row.origin === 'company' && GRID_ELECTRICITY_CATEGORIES.includes(row.category),
    ),
  )
  const builtInFactor = new Map<string, number>()
  for (const year of new Set([...recount].map((row) => row.year))) {
    const ids = [...new Set([...recount].filter((row) => row.year === year).map((row) => row.sourceId))]
    for (const [sourceId, values] of await factorValuesFor(db, null, ids, year)) {
      for (const value of values) builtInFactor.set(`${sourceId}|${value.unit}|${year}`, value.kgCo2ePerUnit)
    }
  }

  const current = emptyTotals()
  const previous = emptyTotals()
  let currentRows = 0
  let previousRows = 0
  for (const row of rows) {
    const totals = row.current ? current : previous
    if (row.current) currentRows++
    else previousRows++
    const scope = row.scope as Scope
    let kg = row.kg
    if (recount.has(row)) {
      const factor = builtInFactor.get(`${row.sourceId}|${row.unit}|${row.year}`)
      if (factor !== undefined) kg = row.amount * factor
    }
    totals.scopeKg[scope] = (totals.scopeKg[scope] ?? 0) + kg
    if (scope === 2) {
      totals.scope2RecordedKg += row.kg
      if (!row.builtIn) totals.scope2OwnSourcesKg += row.kg
    }
  }

  return {
    start,
    end,
    months: months.filter((row) => row.verified > 0).map((row) => row.month),
    counts: {
      verified: months.reduce((sum, row) => sum + row.verified, 0),
      pending: months.reduce((sum, row) => sum + row.pending, 0),
    },
    current: currentRows > 0 ? current : null,
    previous: previousRows > 0 ? { start: before.start, end: before.end, totals: previous } : null,
  }
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/** "2025-07-01" -> "1 July 2025" */
export const dateText = (date: string) => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`

/** ["2025-07", "2025-08", "2025-10"] -> "July 2025 to August 2025 and October 2025" */
export function monthsText(months: string[]) {
  const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
  const name = (value: number) => `${MONTHS[value % 12]} ${Math.floor(value / 12)}`
  const ranges: [number, number][] = []
  for (const value of months.map(index).sort((a, b) => a - b)) {
    const last = ranges.at(-1)
    if (last && value === last[1] + 1) last[1] = value
    else ranges.push([value, value])
  }
  const parts = ranges.map(([first, last]) => (first === last ? name(first) : `${name(first)} to ${name(last)}`))
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

/**
 * The facts of the greenhouse gas section. `scope3`: false when the report
 * uses the Scope 3 relief; `comparatives`: false with the relief for them.
 */
export function emissionFacts(
  figures: IfrsFigures,
  { scope3, comparatives }: { scope3: boolean; comparatives: boolean },
): Fact[] {
  const facts: Fact[] = []
  const now = figures.current
  if (!now) return facts
  const digits = Object.values(now.scopeKg).reduce((sum, kg) => sum + kg, 0) >= 10_000 ? 1 : 3
  const tonnes = (kg: number) => `${amountText(kg / 1000, digits, 'en')} ${TONNES_CO2E.en}`
  const figure = (id: string, label: string, kg: number) => facts.push({ id, kind: 'figure', label, value: tonnes(kg) })
  const text = (id: string, label: string, value: string) => facts.push({ id, kind: 'text', label, value })

  const scopes = (totals: PeriodTotals) => ([1, 2, 3] as const).filter((scope) => totals.scopeKg[scope] !== undefined && (scope3 || scope !== 3))
  const total = (totals: PeriodTotals) => scopes(totals).reduce((sum, scope) => sum + totals.scopeKg[scope]!, 0)
  const scopeList = (list: Scope[]) =>
    list.length === 1 ? `Scope ${list[0]}` : `Scopes ${list.slice(0, -1).join(', ')} and ${list.at(-1)}`

  text('P2', 'Months of the financial year with verified emissions data', monthsText(figures.months))
  const reported = scopes(now)
  figure('F1', `Total emissions in the financial year (${scopeList(reported)})`, total(now))
  if (now.scopeKg[1] !== undefined) figure('F2', 'Scope 1 emissions in the financial year', now.scopeKg[1])
  if (now.scopeKg[2] !== undefined) {
    figure('F3', "Scope 2 emissions in the financial year, location-based (with the grid's average emission factors)", now.scopeKg[2])
    if (tonnes(now.scope2RecordedKg) !== tonnes(now.scopeKg[2])) {
      figure('F5', "Scope 2 emissions in the financial year with the company's own (for example its supplier's) electricity factors", now.scope2RecordedKg)
    }
    if (now.scope2OwnSourcesKg > 0) {
      figure('F6', "Part of Scope 2 from emission sources the company defined itself (counted as recorded)", now.scope2OwnSourcesKg)
    }
  }
  if (scope3 && now.scopeKg[3] !== undefined) figure('F4', 'Scope 3 emissions in the financial year', now.scopeKg[3])
  if (!scope3) text('N1', 'Scope 3 emissions', 'Not reported for this financial year: the report uses the transition relief for Scope 3')

  const before = figures.previous
  if (!comparatives) {
    text('N2', "The previous financial year's emissions", 'Not reported: this is the first report, and it uses the relief for comparative figures')
  } else if (before) {
    const was = before.totals
    text('P3', 'The previous financial year', `${dateText(before.start)} to ${dateText(before.end)}`)
    figure('F7', `Total emissions in the previous financial year (${scopeList(scopes(was))})`, total(was))
    if (was.scopeKg[1] !== undefined) figure('F8', 'Scope 1 emissions in the previous financial year', was.scopeKg[1])
    if (was.scopeKg[2] !== undefined) figure('F9', 'Scope 2 emissions in the previous financial year, location-based', was.scopeKg[2])
    if (scope3 && was.scopeKg[3] !== undefined) figure('F10', 'Scope 3 emissions in the previous financial year', was.scopeKg[3])
  }
  return facts
}

/** The figures (kind "figure") among facts, the way they're stored to compare later */
export const figuresOf = (facts: Fact[]) => facts.filter((fact) => fact.kind === 'figure')

/** Labels of figures that differ between what a text was checked against and now (added or gone ones too) */
export function changedFigures(before: Fact[], now: Fact[]): string[] {
  const values = (list: Fact[]) => new Map(list.map((fact) => [fact.id, fact]))
  const [old, next] = [values(before), values(now)]
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter((id) => old.get(id)?.value !== next.get(id)?.value)
    .map((id) => (next.get(id) ?? old.get(id))!.label)
}
