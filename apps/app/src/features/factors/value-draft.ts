import { OWN_FACTOR_LIMITS, tidyText } from '@hub/shared/factors'
import type { ValueInput } from './own-factors'

/*
  What someone types for own factors (value-fields.tsx shows the fields), and
  checking it. One or more years, each with its factor, and one reference and
  notes for all of them (e.g. a supplier report covering several years).
*/

/** One year and its factor. `key` keeps React rows stable while years change */
export type YearRow = { key: number; year: string; value: string }
export type ValueDraft = { rows: YearRow[]; reference: string; notes: string }
/** Errors by field; a row's error is keyed by its `key` */
export type ValueErrors = { reference?: string; rows?: Record<number, string> }

let nextKey = 0
export const yearRow = (year: number, value = ''): YearRow => ({ key: ++nextKey, year: String(year), value })

export const emptyValue = (year = new Date().getFullYear()): ValueDraft => ({
  rows: [yearRow(year)],
  reference: '',
  notes: '',
})

/**
 * The year for one more row: the year after the last row, or the nearest
 * free one before (never in the future, never one that's already there).
 */
export function nextRowYear(rows: YearRow[], thisYear = new Date().getFullYear()) {
  const taken = new Set(rows.map((row) => Number(row.year)))
  const last = Number(rows.at(-1)?.year ?? thisYear)
  for (let year = last + 1; year <= thisYear; year++) if (!taken.has(year)) return year
  for (let year = last - 1; year >= OWN_FACTOR_LIMITS.firstYear; year--) if (!taken.has(year)) return year
  return null
}

/** "0.74" -> 0.74; null when it's empty or not a number (Number('') would be 0) */
export const toNumber = (text: string) => {
  const value = text.trim() === '' ? NaN : Number(text)
  return Number.isFinite(value) ? value : null
}

/** The values to send (oldest year first), or what is wrong with each field (the API checks the same rules) */
export function checkValue(draft: ValueDraft): { values: ValueInput[] } | { errors: ValueErrors } {
  const rows: Record<number, string> = {}
  const seen = new Set<string>()
  for (const row of draft.rows) {
    const kgCo2ePerUnit = toNumber(row.value)
    if (seen.has(row.year)) rows[row.key] = `${row.year} is there twice. Choose another year or remove this row.`
    else if (kgCo2ePerUnit === null) rows[row.key] = 'Enter the factor as a number, e.g. 0.74'
    else if (kgCo2ePerUnit < 0) rows[row.key] = "A factor can't be negative"
    else if (kgCo2ePerUnit > OWN_FACTOR_LIMITS.maxValue) rows[row.key] = 'That factor looks too large'
    seen.add(row.year)
  }
  const errors: ValueErrors = Object.keys(rows).length > 0 ? { rows } : {}
  const reference = tidyText(draft.reference)
  if (!reference) errors.reference = 'Say where the values come from, e.g. a certificate or a report'
  if (Object.keys(errors).length > 0) return { errors }
  const notes = draft.notes.trim() || null
  const values = draft.rows
    .map((row) => ({ year: Number(row.year), kgCo2ePerUnit: toNumber(row.value)!, reference, notes }))
    .sort((a, b) => a.year - b.year)
  return { values }
}

/** The request body parts for these values: the first, and the other years */
export function splitValues([first, ...others]: ValueInput[]) {
  return {
    value: first!,
    otherYears: others.length > 0 ? others.map(({ year, kgCo2ePerUnit }) => ({ year, kgCo2ePerUnit })) : undefined,
  }
}

/** aria attributes of a field with an error */
export const invalidProps = (id: string, error?: string) =>
  ({ 'aria-invalid': Boolean(error), 'aria-describedby': error ? `${id}-error` : undefined }) as const
