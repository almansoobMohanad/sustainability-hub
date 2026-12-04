import { createHash } from 'node:crypto'
import { and, desc, eq, sql, type Database } from '@hub/db'
import { emissionEntries, emissionSources } from '@hub/db/schema'
import { MALAY_MONTHS, type DraftLanguage, type Fact } from '../ai/draft'
import { readableSourceNames } from './source-names'

/*
  What an emissions summary is written from: one year's figures, calculated by
  Postgres from VERIFIED entries only (the dashboard's totals also count
  pending ones, so the page says how many are left out).

  Every fact has a fixed id, so a text written earlier can get newer figures:
    P1            the months covered
    F1            the total
    F2, F3, F4    Scope 1, 2, 3 (only scopes with verified entries: "no data" isn't 0)
    S1-S3         the names of the three largest sources (readable: source-names.ts)
    F5-F7         their emissions
    F8            last year's total for the same months
    C1            lower, higher or the same
    F9, F10       the difference, and as a percentage (not if it's the same)

  F8-F10 and C1 exist only when last year has verified entries for EVERY month
  this year has; they compare exactly those months.

  The figures' texts (units, month names, "lower") are in the summary's
  language. Labels are only for the AI and the page, always in English.
*/

/**
 * TO CHECK BEFORE RELEASE: is "tan CO2e" the right Malay for "tonnes CO2e"?
 * Nobody has confirmed it yet (AGENTS.md, "AI release checklist"). It's only
 * written here. Saved summaries get a new version through "Update figures".
 */
export const TONNES_CO2E: Record<DraftLanguage, string> = { en: 'tonnes CO2e', ms: 'tan CO2e' }

const WORDS = {
  en: {
    months: [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ],
    to: 'to',
    and: 'and',
    lessThan: 'less than',
    lower: 'lower',
    higher: 'higher',
    same: 'the same',
  },
  ms: {
    months: MALAY_MONTHS,
    to: 'hingga',
    and: 'dan',
    lessThan: 'kurang daripada',
    lower: 'lebih rendah',
    higher: 'lebih tinggi',
    same: 'sama',
  },
} satisfies Record<DraftLanguage, unknown>

type Scope = 1 | 2 | 3

export type SummaryData = {
  /** The months (1-12) with verified entries, in order; at least one */
  months: number[]
  totalKg: number
  /** Only scopes with verified entries */
  scopeKg: Partial<Record<Scope, number>>
  /** Largest first, at most three, none with zero emissions */
  topSources: { label: string; kg: number }[]
  /** Last year's total for the same months; null when it can't be compared */
  previousKg: number | null
}

export type SummaryCounts = { verified: number; pending: number }

/**
 * One company's year. `data` is null without verified entries. Two small
 * queries whatever the number of entries (at most 72 rows and 3 rows), on one
 * snapshot of the database, so the sources always belong to the totals.
 */
export async function readSummaryData(
  db: Database,
  companyId: string,
  year: number,
): Promise<{ data: SummaryData | null; counts: SummaryCounts }> {
  const { rows, sources } = await db.transaction(
    async (tx) => {
      const isVerified = sql`${emissionEntries.status} = 'verified'`
      const total = sql<number>`sum(${emissionEntries.co2eKg})`.mapWith(Number)
      return {
        rows: await tx
          .select({
            year: emissionEntries.reportingYear,
            month: sql<number>`extract(month from ${emissionEntries.periodStart})::int`.mapWith(Number),
            scope: emissionEntries.scope,
            kg: sql<number>`coalesce(sum(${emissionEntries.co2eKg}) filter (where ${isVerified}), 0)`.mapWith(Number),
            verified: sql<number>`(count(*) filter (where ${isVerified}))::int`,
            pending: sql<number>`(count(*) filter (where ${emissionEntries.status} = 'pending'))::int`,
          })
          .from(emissionEntries)
          .where(
            and(
              eq(emissionEntries.organizationId, companyId),
              sql`${emissionEntries.periodStart} >= ${`${year - 1}-01-01`}::date`,
              sql`${emissionEntries.periodStart} < ${`${year + 1}-01-01`}::date`,
            ),
          )
          .groupBy(emissionEntries.reportingYear, sql`2`, emissionEntries.scope),
        sources: await tx
          .select({
            category: emissionSources.category,
            name: emissionSources.name,
            library: emissionSources.libraryCode,
            kg: total,
          })
          .from(emissionEntries)
          .innerJoin(emissionSources, eq(emissionSources.id, emissionEntries.sourceId))
          .where(
            and(
              eq(emissionEntries.organizationId, companyId),
              isVerified,
              sql`${emissionEntries.periodStart} >= ${`${year}-01-01`}::date`,
              sql`${emissionEntries.periodStart} < ${`${year + 1}-01-01`}::date`,
            ),
          )
          .groupBy(emissionSources.id, emissionSources.category, emissionSources.name)
          .having(sql`sum(${emissionEntries.co2eKg}) > 0`)
          // The id decides ties, so the order never changes by itself
          .orderBy(desc(sql`sum(${emissionEntries.co2eKg})`), emissionSources.id)
          .limit(3),
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )

  const counts: SummaryCounts = { verified: 0, pending: 0 }
  const months = new Set<number>()
  const scopeKg: SummaryData['scopeKg'] = {}
  const previous = new Map<number, number>()
  let totalKg = 0
  for (const row of rows) {
    if (row.year === year) counts.pending += row.pending
    if (row.verified === 0) continue
    if (row.year === year) {
      const scope = row.scope as Scope
      counts.verified += row.verified
      months.add(row.month)
      scopeKg[scope] = (scopeKg[scope] ?? 0) + row.kg
      totalKg += row.kg
    } else {
      previous.set(row.month, (previous.get(row.month) ?? 0) + row.kg)
    }
  }
  if (months.size === 0) return { data: null, counts }

  const covered = [...months].sort((a, b) => a - b)
  const comparable = covered.every((month) => previous.has(month))
  const names = readableSourceNames(sources.map((source) => ({ ...source, own: source.library === null })))
  const previousKg = comparable ? covered.reduce((sum, month) => sum + previous.get(month)!, 0) : 0
  return {
    data: {
      months: covered,
      totalKg,
      scopeKg,
      topSources: sources.map((source, index) => ({ label: names[index], kg: source.kg })),
      // Nothing to compare with zero
      previousKg: previousKg > 0 ? previousKg : null,
    },
    counts,
  }
}

/** [1, 2, 3, 5] -> "January to March and May 2026" */
function periodText(months: number[], year: number, language: DraftLanguage) {
  const words = WORDS[language]
  const ranges: [number, number][] = []
  for (const month of months) {
    const last = ranges.at(-1)
    if (last && month === last[1] + 1) last[1] = month
    else ranges.push([month, month])
  }
  const parts = ranges.map(([first, last]) => {
    const names = [words.months[first - 1], words.months[last - 1]]
    if (first === last) return names[0]
    return names.join(last === first + 1 ? ` ${words.and} ` : ` ${words.to} `)
  })
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} ${words.and} ${parts.at(-1)}`
  return `${list} ${year}`
}

/** A number with a fixed number of decimals; something small is "less than 0.1", never "0.0" */
export function amountText(value: number, digits: number, language: DraftLanguage) {
  const smallest = 10 ** -digits
  const format = (number: number) =>
    number.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return value > 0 && value < smallest / 2 ? `${WORDS[language].lessThan} ${format(smallest)}` : format(value)
}

export function summaryFacts(data: SummaryData, year: number, language: DraftLanguage): Fact[] {
  const words = WORDS[language]
  // One precision for all amounts of a summary: more decimals for small companies
  const digits = data.totalKg >= 10_000 ? 1 : 3
  const tonnes = (kg: number) => `${amountText(kg / 1000, digits, language)} ${TONNES_CO2E[language]}`
  const facts: Fact[] = []
  const figure = (id: string, label: string, value: string) => facts.push({ id, kind: 'figure', label, value })
  const text = (id: string, label: string, value: string) => facts.push({ id, kind: 'text', label, value })

  text('P1', `Months covered in ${year}`, periodText(data.months, year, language))
  figure('F1', `Total emissions in the months covered in ${year}`, tonnes(data.totalKg))
  for (const scope of [1, 2, 3] as const) {
    const kg = data.scopeKg[scope]
    if (kg !== undefined) figure(`F${scope + 1}`, `Scope ${scope} emissions in the months covered in ${year}`, tonnes(kg))
  }
  const places = ['Largest', 'Second largest', 'Third largest']
  data.topSources.slice(0, 3).forEach((source, index) => {
    text(`S${index + 1}`, `${places[index]} source`, source.label)
    figure(`F${index + 5}`, `Emissions of the ${places[index].toLowerCase()} source`, tonnes(source.kg))
  })

  if (data.previousKg !== null) {
    const difference = data.totalKg - data.previousKg
    const same = Math.abs(difference) / 1000 < 10 ** -digits / 2
    figure('F8', `Total emissions in the same months of ${year - 1}`, tonnes(data.previousKg))
    text(
      'C1',
      `The ${year} total compared with the same months of ${year - 1}`,
      same ? words.same : difference < 0 ? words.lower : words.higher,
    )
    if (!same) {
      const percent = (Math.abs(difference) / data.previousKg) * 100
      figure('F9', `Difference between the two totals`, tonnes(Math.abs(difference)))
      figure('F10', `The same difference as a percentage of the ${year - 1} total`, `${amountText(percent, 1, language)}%`)
    }
  }
  return facts
}

export function summaryTask(year: number) {
  return (
    `Write a short summary of a company's greenhouse gas emissions in ${year}: the months covered, the total, each ` +
    'scope that has a figure, and the largest sources with their emissions. If the facts compare the total with the ' +
    `same months of ${year - 1}, also give that year's total, and say by how much and by what percentage the new ` +
    'total is lower or higher (or that it is the same). Use every figure once, in two or three short paragraphs. ' +
    SOURCE_NAMES +
    " Don't mention scopes or comparisons that aren't in the facts; they aren't missing."
  )
}

/*
  "You may reword source names" (2026-12-02) made the AI copy them as they
  are, so Malay texts kept the English names; "write them in natural words"
  had worked. Translating is said here too, not only in the Malay rules.
*/
const SOURCE_NAMES =
  "Source names are in English: write each one in natural words in the text's language (translated if that " +
  "isn't English), and keep every detail in it, for example the region of grid electricity."

/*
  For "Change with AI". The task of a new summary asks for every figure, and
  in the comparisons the AI followed it over the request ("make it shorter")
  and added facts the text didn't have. So a change gets its own task.
*/
export function summaryChangeTask(year: number) {
  return (
    `Change this summary of a company's greenhouse gas emissions in ${year} as "change_request" asks. It covers ` +
    'what "current_text" covers: use other facts only if change_request asks for them, and leave out figures ' +
    `if it asks for a shorter text. ${SOURCE_NAMES}`
  )
}

/**
 * Identifies the facts a text was written from. It changes when something a
 * reader could see changes, not for a difference too small to show. Always
 * from the English texts, so it's the same for both languages.
 */
export function fingerprint(data: SummaryData, year: number) {
  return createHash('sha256').update(JSON.stringify(summaryFacts(data, year, 'en'))).digest('base64url')
}
