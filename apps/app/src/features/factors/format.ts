import { FACTOR_ORIGIN_TITLES, type FactorOrigin } from '@hub/shared/factors'

/** Display helpers for emission factors. */

/** 3104.16462 -> "3,104.16", 0.13096 -> "0.13096" (enough digits for small factors, not too many for big ones) */
export function formatFactor(kgCo2ePerUnit: number) {
  return kgCo2ePerUnit.toLocaleString('en', { maximumSignificantDigits: 6 })
}

/** The UK units are plural or technical; "per ..." reads better with these */
const PER_UNIT: Record<string, string> = {
  litres: 'litre',
  tonnes: 'tonne',
  'cubic metres': 'cubic metre',
  'million litres': 'million litres',
  miles: 'mile',
  'passenger.km': 'passenger km',
  'tonne.km': 'tonne km',
  'Room per night': 'room night',
  'per FTE Working Hour': 'FTE working hour',
}

/** "litres" -> "kg CO2e per litre" */
export function perUnit(unit: string) {
  return `kg CO2e per ${PER_UNIT[unit] ?? unit}`
}

/** Unit as a short label for lists: "per FTE Working Hour" -> "FTE working hours" */
export function unitLabel(unit: string) {
  if (unit === 'per FTE Working Hour') return 'FTE working hours'
  if (unit === 'Room per night') return 'room nights'
  return unit.replace('.km', ' km')
}

/**
 * The years people can pick: from the library's first year to this year
 * (newest first). Years without their own factor set (e.g. this year before the
 * UK publishes it) use the latest earlier set, and the page says so.
 */
export function selectableYears(libraryYears: number[], now = new Date(), firstOwnYear: number | null = null) {
  // Own factors can start before the library (e.g. 2017), so the menu reaches back to them too
  const first = Math.min(...libraryYears, now.getFullYear(), firstOwnYear ?? Infinity)
  const last = Math.max(now.getFullYear(), ...libraryYears)
  return Array.from({ length: last - first + 1 }, (_, index) => last - index)
}

/**
 * Where a factor comes from and, when it's for another year than the reporting
 * year, why that one is used. For the (i) and the year badge.
 */
export function factorSourceText(
  factor: { origin: FactorOrigin; year: number; reference: string | null },
  year: number,
) {
  if (factor.origin === 'company') {
    const from = `Your company's own factor for ${factor.year}${factor.reference ? ` (${factor.reference})` : ''}.`
    if (factor.year === year) return from
    return factor.year < year
      ? `${from} It keeps applying to later years, also instead of newer built-in factors, until you add a newer own factor.`
      : `${from} There is no earlier one, so it is used for ${year} too.`
  }
  const from = `${FACTOR_ORIGIN_TITLES[factor.origin]}, ${factor.year}.`
  if (factor.year === year) return from
  return factor.year < year
    ? `${from} There is no ${year} factor for this source yet, so the latest earlier one is used.`
    : `${from} There is no ${year} factor for this source, so the earliest available one is used.`
}
