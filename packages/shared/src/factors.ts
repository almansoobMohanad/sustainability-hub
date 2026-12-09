/*
  Emission factors: where a value comes from, the electricity grids a company
  can be on, and the rules for a company's own factors. Used by the API (which
  enforces them) and the app (labels, forms, warnings).
*/

/**
 * Where a factor comes from: one of the built-in libraries (their codes in the
 * database) or the company itself. Stored with every entry: never rename.
 */
export const FACTOR_ORIGINS = ['uk-ghg', 'my-grid', 'company'] as const
export type FactorOrigin = (typeof FACTOR_ORIGINS)[number]

export function isFactorOrigin(value: unknown): value is FactorOrigin {
  return typeof value === 'string' && (FACTOR_ORIGINS as readonly string[]).includes(value)
}

/** "UK 2025", "Malaysia 2024", "Own 2024": short, for next to a value */
export function factorLabel(origin: FactorOrigin, year: number) {
  return `${origin === 'company' ? 'Own' : origin === 'my-grid' ? 'Malaysia' : 'UK'} ${year}`
}

/** The publisher's name for the built-in factors, for explanations */
export const FACTOR_ORIGIN_TITLES: Record<FactorOrigin, string> = {
  'uk-ghg': 'UK Government GHG Conversion Factors',
  'my-grid': 'Grid Emission Factor (Energy Commission, Malaysia)',
  company: "Your company's own factor",
}

/*
  The electricity grids. The grid decides which electricity source a new
  company starts with, because grids differ a lot: Peninsular Malaysia's 2024
  factor is about 3.6 times the UK's. "other" has no built-in source (the
  company adds its own). Stored in company_settings: never rename one.
*/
export const ELECTRICITY_REGIONS = ['peninsular', 'sabah', 'sarawak', 'uk', 'other'] as const
export type ElectricityRegion = (typeof ELECTRICITY_REGIONS)[number]

export const ELECTRICITY_REGION_LABELS: Record<ElectricityRegion, string> = {
  peninsular: 'Peninsular Malaysia',
  sabah: 'Sabah and Labuan',
  sarawak: 'Sarawak',
  uk: 'United Kingdom',
  other: 'Another country',
}

/** The grids with a built-in electricity source */
export const GRID_REGIONS = ['peninsular', 'sabah', 'sarawak', 'uk'] as const
export type GridRegion = (typeof GRID_REGIONS)[number]

/** Each grid's electricity source: its library and its stable key in it */
export const GRID_SOURCES: Record<GridRegion, { library: 'uk-ghg' | 'my-grid'; key: string }> = {
  peninsular: { library: 'my-grid', key: '2 > malaysia electricity > grid electricity > electricity: peninsular malaysia' },
  sabah: { library: 'my-grid', key: '2 > malaysia electricity > grid electricity > electricity: sabah' },
  sarawak: { library: 'my-grid', key: '2 > malaysia electricity > grid electricity > electricity: sarawak' },
  uk: { library: 'uk-ghg', key: '2 > uk electricity > electricity generated > electricity: uk' },
}

export function isGridRegion(value: unknown): value is GridRegion {
  return typeof value === 'string' && (GRID_REGIONS as readonly string[]).includes(value)
}

export function isElectricityRegion(value: unknown): value is ElectricityRegion {
  return typeof value === 'string' && (ELECTRICITY_REGIONS as readonly string[]).includes(value)
}

/** Categories of the built-in grid electricity sources (measured in kWh), e.g. for SEDG's electricity figure */
export const GRID_ELECTRICITY_CATEGORIES: readonly string[] = ['UK electricity', 'Malaysia electricity']

export const OWN_FACTOR_LIMITS = {
  /** Own sources per company, archived ones included (their list is sent whole) */
  sources: 300,
  /** Own values (unit x year) per source */
  valuesPerSource: 100,
  /** Years saved together in one go (e.g. a supplier report covering several years) */
  yearsAtOnce: 30,
  /** Largest value accepted, in kg CO2e per unit (anything bigger is surely a typo) */
  maxValue: 1_000_000,
  firstYear: 1990,
  nameLength: 120,
  categoryLength: 60,
  unitLength: 40,
  referenceLength: 300,
  notesLength: 1000,
} as const

/**
 * The value that applies in a year: the one for that year, else the latest
 * earlier one, else the earliest later one. On a tie the value that comes FIRST
 * in the list wins, so list own values before built-in ones (the API uses this
 * in factors/factor-values.ts; the app to compare and explain).
 */
export function valueForYear<T extends { year: number }>(values: T[], year: number): T | undefined {
  const earlier = values.filter((value) => value.year <= year)
  if (earlier.length > 0) return earlier.reduce((best, value) => (value.year > best.year ? value : best))
  return values.reduce<T | undefined>((best, value) => (!best || value.year < best.year ? value : best), undefined)
}

/**
 * Which years an own value is used for (valueForYear's rule), e.g. "2022 to
 * 2023", "From 2024 on" or "Up to 2017". `years`: the years of every other
 * value of the same source and unit, own AND built-in. It applies from its
 * year until the next year that has any value, and also before it when no
 * value is older. (An own value always wins its own year.)
 */
export function yearsCovered(year: number, years: number[]) {
  const next = Math.min(...years.filter((other) => other > year))
  const first = !years.some((other) => other < year)
  if (next === Infinity) return first ? 'All years' : `From ${year} on`
  if (first) return `Up to ${next - 1}`
  return next - 1 === year ? `${year} only` : `${year} to ${next - 1}`
}

/** Units offered for a new source; people can also type their own */
export const COMMON_UNITS = ['kWh', 'litres', 'kg', 'tonnes', 'cubic metres', 'km', 'tonne.km', 'passenger.km', 'GJ'] as const

/** One space between words, none at the ends: how names, units and references are stored */
export const tidyText = (text: string) => text.trim().replace(/\s+/g, ' ')

/**
 * Values above these are unusual when there's no built-in factor to compare
 * with (most often grams instead of kilograms, or per MWh instead of per kWh).
 */
const UNUSUAL_ABOVE: Record<string, number> = { kWh: 2, litres: 10, km: 5, 'tonne.km': 5, 'passenger.km': 2, 'cubic metres': 10 }

/**
 * A warning (never a refusal) about a value that looks wrong: zero, more than
 * 10 times away from the built-in factor for the same unit, or unusually high.
 */
export function factorWarning(value: number, unit: string, builtIn: number | null): string | null {
  if (value === 0) return 'A factor of 0 means no emissions at all. Use it only if your evidence says so.'
  if (builtIn !== null && builtIn > 0) {
    const ratio = value / builtIn
    if (ratio > 10 || ratio < 0.1) {
      return 'This is more than 10 times different from the built-in factor. Check the value and that it is in kg CO2e per unit.'
    }
    return null
  }
  const limit = UNUSUAL_ABOVE[unit]
  return limit !== undefined && value > limit
    ? 'This is unusually high for this unit. Check the value and that it is in kg CO2e per unit, not grams.'
    : null
}
