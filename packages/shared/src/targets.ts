/*
  Reduction targets: the rules shared by the API (which enforces them) and the
  app (which shows them in the form and on the pages).

  A target says: emissions of these scopes, measured in absolute tonnes or as
  an intensity (tonnes per unit of a business metric such as revenue), shall
  be X% lower in the target year than in the base year. Optional milestones
  on the way (e.g. 25% less by 2028) bend the path; without them the path is a
  straight line from the base year to the target year, which is how the
  SBTi's absolute contraction method draws it.

  Progress is always measured on VERIFIED entries of complete calendar years
  (the API does that); the base year's figures are copied when the target is
  set, so a late correction can't move the target silently (people see that
  the base year's figures changed and update it, with a reason, which IFRS S2
  asks companies to explain).

  Ids stored in the database (kinds, presets, statuses) must never be renamed.
*/

export const TARGET_SCOPES = [1, 2, 3] as const
export type TargetScope = (typeof TARGET_SCOPES)[number]

export const TARGET_KINDS = ['absolute', 'intensity'] as const
export type TargetKind = (typeof TARGET_KINDS)[number]

export const TARGET_PRESETS = ['sbti_15', 'sme_climate_hub', 'net_zero', 'custom'] as const
export type TargetPreset = (typeof TARGET_PRESETS)[number]

export const TARGET_LIMITS = {
  /** Targets a company keeps, archived ones included */
  perCompany: 30,
  milestones: 5,
  name: 100,
  notes: 2_000,
  reason: 500,
  /** Base year to target year */
  longestYears: 50,
  firstYear: 1990,
  lastYear: 2100,
} as const

/** Business metrics: the denominators of intensity targets (revenue, tonnes produced, floor area...) */
export const METRIC_LIMITS = {
  perCompany: 10,
  name: 60,
  unit: 30,
  /** Year values sent at once */
  valuesAtOnce: 60,
  maxValue: 1e15,
} as const

/** The SBTi's minimum pace for a 1.5 °C-aligned absolute target: 4.2% of the base year each year */
export const SBTI_YEARLY_PERCENT = 4.2

export type Milestone = { year: number; reductionPercent: number }

export type TargetInput = {
  name: string
  scopes: TargetScope[]
  kind: TargetKind
  /** The business metric of an intensity target; null for an absolute one */
  metricId: string | null
  baseYear: number
  targetYear: number
  /** How much lower than the base year, in % (0-100] */
  reductionPercent: number
  preset: TargetPreset
  milestones: Milestone[]
  notes: string | null
}

/** The part of a target that draws its path */
export type TargetPath = Pick<TargetInput, 'baseYear' | 'targetYear' | 'reductionPercent' | 'milestones'>

export const KIND_LABELS: Record<TargetKind, string> = {
  absolute: 'Absolute',
  intensity: 'Intensity',
}

export const PRESET_INFO: Record<TargetPreset, { label: string; info: string; scopes: TargetScope[] }> = {
  sbti_15: {
    label: '1.5 °C pace',
    info:
      'At least 4.2% of the base year less every year, for Scope 1 and 2: the minimum pace the Science Based Targets ' +
      'initiative (SBTi) asks of a 1.5 °C-aligned near-term target. Following its pace is not the same as having a ' +
      'target validated by the SBTi.',
    scopes: [1, 2],
  },
  sme_climate_hub: {
    label: 'Halve in 10 years',
    info:
      'Half the Scope 1 and 2 emissions within 10 years: the pace of the SME Climate Hub commitment for small and ' +
      'medium-sized businesses (UN Race to Zero).',
    scopes: [1, 2],
  },
  net_zero: {
    label: 'Net zero by 2050',
    info:
      '90% less by 2050 at the latest, all scopes: the deep cut a net-zero target needs before the rest may be ' +
      'balanced with carbon removals (as in the SBTi Corporate Net-Zero Standard).',
    scopes: [1, 2, 3],
  },
  custom: {
    label: 'Own target',
    info: 'Choose the scopes, the years and the reduction yourselves.',
    scopes: [1, 2],
  },
}

export const isTargetScope = (value: unknown): value is TargetScope => value === 1 || value === 2 || value === 3
export const isTargetKind = (value: unknown): value is TargetKind => (TARGET_KINDS as readonly unknown[]).includes(value)
export const isTargetPreset = (value: unknown): value is TargetPreset =>
  (TARGET_PRESETS as readonly unknown[]).includes(value)

/** One decimal, without floating-point noise (33.599999 -> 33.6) */
export const roundPercent = (value: number) => Math.round(value * 10) / 10

/** Scopes as stored and compared: unique, in order */
export const normaliseScopes = (scopes: readonly number[]) =>
  [...new Set(scopes)].filter(isTargetScope).sort((a, b) => a - b)

/** "Scope 1", "Scope 1 and 2", "Scope 1, 2 and 3" */
export function scopesLabel(scopes: readonly number[]) {
  const list = normaliseScopes(scopes)
  if (list.length === 0) return 'No scope'
  if (list.length === 1) return `Scope ${list[0]}`
  return `Scope ${list.slice(0, -1).join(', ')} and ${list.at(-1)}`
}

/** "Scope 1 and 2: 42% less by 2030" (the name a new target gets unless people type one) */
export function suggestedTargetName(input: Pick<TargetInput, 'scopes' | 'kind' | 'reductionPercent' | 'targetYear'>) {
  const what = `${scopesLabel(input.scopes)}${input.kind === 'intensity' ? ' intensity' : ''}`
  return `${what}: ${formatPercent(input.reductionPercent)} less by ${input.targetYear}`
}

/** "42%", "33.6%" */
export const formatPercent = (value: number) => `${roundPercent(value).toLocaleString('en-GB')}%`

/** The reduction the SBTi's minimum pace gives between two years (4.2% a year, at most 100%) */
export const sbtiPercent = (baseYear: number, targetYear: number) =>
  Math.min(100, roundPercent(SBTI_YEARLY_PERCENT * Math.max(0, targetYear - baseYear)))

/**
 * What a preset fills in for a base year: the scopes, the target year and the
 * reduction. People may change them afterwards; then the target only keeps the
 * preset's name while it still meets it (presetMatches).
 */
export function presetValues(preset: TargetPreset, baseYear: number, thisYear: number) {
  const scopes = PRESET_INFO[preset].scopes
  switch (preset) {
    case 'sbti_15': {
      // SBTi near-term targets cover 5 to 10 years from when they are set
      const targetYear = Math.max(thisYear + 5, baseYear + 5)
      return { scopes, targetYear, reductionPercent: sbtiPercent(baseYear, targetYear) }
    }
    case 'sme_climate_hub':
      return { scopes, targetYear: Math.max(baseYear + 10, thisYear + 1), reductionPercent: 50 }
    case 'net_zero':
      return { scopes, targetYear: Math.max(2050, baseYear + 1), reductionPercent: 90 }
    case 'custom':
      return { scopes, targetYear: Math.max(thisYear + 5, baseYear + 1), reductionPercent: 30 }
  }
}

/**
 * Whether a target still meets its preset, so its label ("1.5 °C pace") stays
 * true. The API stores 'custom' for a target that doesn't.
 */
export function presetMatches(input: Pick<TargetInput, 'preset' | 'scopes' | 'kind' | 'baseYear' | 'targetYear' | 'reductionPercent'>) {
  const scopes = normaliseScopes(input.scopes)
  const coversOneAndTwo = scopes.includes(1) && scopes.includes(2)
  const years = input.targetYear - input.baseYear
  switch (input.preset) {
    case 'custom':
      return true
    case 'sbti_15':
      // A faster pace is fine; slower isn't. The SBTi's pace is for absolute emissions.
      return coversOneAndTwo && input.kind === 'absolute' && years > 0 && input.reductionPercent >= sbtiPercent(input.baseYear, input.targetYear) - 0.05
    case 'sme_climate_hub':
      return coversOneAndTwo && input.kind === 'absolute' && years > 0 && years <= 10 && input.reductionPercent >= 50
    case 'net_zero':
      return coversOneAndTwo && input.kind === 'absolute' && input.targetYear <= 2050 && input.reductionPercent >= 90
  }
}

export type TargetProblem = { field: keyof TargetInput; message: string }

/** Line breaks, tabs and other control characters (they'd break lists and history lines) */
// eslint-disable-next-line no-control-regex -- deliberately matching control characters
const hasControlCharacters = (text: string) => /[\u0000-\u001f\u007f]/.test(text)

const isWholeYear =(value: number) => Number.isInteger(value)
const hasAtMostTwoDecimals = (value: number) => Math.abs(Math.round(value * 100) - value * 100) < 1e-6

/**
 * Everything wrong with a target, the first problem only (the form shows it
 * at the field). `thisYear`: the base year must be a complete year, so at most
 * last year. The API also checks what needs the database (the base year has
 * verified entries; an intensity target's metric exists and has a value for
 * the base year).
 */
export function targetProblem(input: TargetInput, thisYear: number): TargetProblem | null {
  const name = input.name.trim()
  if (!name) return { field: 'name', message: 'Give the target a name.' }
  if (name.length > TARGET_LIMITS.name) return { field: 'name', message: `Keep the name under ${TARGET_LIMITS.name} characters.` }
  if (hasControlCharacters(name)) return { field: 'name', message: "The name has characters that can't be saved." }

  const scopes = normaliseScopes(input.scopes)
  if (scopes.length === 0 || scopes.length !== input.scopes.length) return { field: 'scopes', message: 'Choose at least one scope.' }

  if (!isTargetKind(input.kind)) return { field: 'kind', message: 'Choose absolute or intensity.' }
  if (input.kind === 'intensity' && !input.metricId) return { field: 'metricId', message: 'Choose what the emissions are divided by.' }
  if (input.kind === 'absolute' && input.metricId) return { field: 'metricId', message: 'Only an intensity target uses a business metric.' }

  if (!isWholeYear(input.baseYear) || input.baseYear < TARGET_LIMITS.firstYear) {
    return { field: 'baseYear', message: 'Choose a base year.' }
  }
  if (input.baseYear >= thisYear) {
    return { field: 'baseYear', message: 'The base year must be a complete year, so last year at the latest.' }
  }
  if (!isWholeYear(input.targetYear) || input.targetYear > TARGET_LIMITS.lastYear) {
    return { field: 'targetYear', message: `Choose a target year up to ${TARGET_LIMITS.lastYear}.` }
  }
  if (input.targetYear <= input.baseYear) return { field: 'targetYear', message: 'The target year must come after the base year.' }
  if (input.targetYear - input.baseYear > TARGET_LIMITS.longestYears) {
    return { field: 'targetYear', message: `Keep the target within ${TARGET_LIMITS.longestYears} years of the base year.` }
  }

  const percent = input.reductionPercent
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) {
    return { field: 'reductionPercent', message: 'Enter a reduction above 0% and up to 100%.' }
  }
  if (!hasAtMostTwoDecimals(percent)) return { field: 'reductionPercent', message: 'Use at most 2 decimals.' }

  if (!isTargetPreset(input.preset)) return { field: 'preset', message: 'Choose a starting point.' }

  if (input.milestones.length > TARGET_LIMITS.milestones) {
    return { field: 'milestones', message: `A target can have ${TARGET_LIMITS.milestones} milestones.` }
  }
  const years = new Set<number>()
  for (const milestone of input.milestones) {
    if (!isWholeYear(milestone.year) || milestone.year <= input.baseYear || milestone.year >= input.targetYear) {
      return { field: 'milestones', message: `A milestone's year must lie between ${input.baseYear} and ${input.targetYear}.` }
    }
    if (years.has(milestone.year)) return { field: 'milestones', message: `${milestone.year} has two milestones.` }
    years.add(milestone.year)
    const value = milestone.reductionPercent
    if (!Number.isFinite(value) || value <= 0 || value >= percent || !hasAtMostTwoDecimals(value)) {
      return { field: 'milestones', message: `A milestone's reduction must lie between 0% and ${formatPercent(percent)}.` }
    }
  }
  const sorted = sortedMilestones(input.milestones)
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index]!.reductionPercent <= sorted[index - 1]!.reductionPercent) {
      return { field: 'milestones', message: 'Later milestones must ask for a bigger reduction than earlier ones.' }
    }
  }

  if (input.notes !== null && input.notes.length > TARGET_LIMITS.notes) {
    return { field: 'notes', message: `Keep the notes under ${TARGET_LIMITS.notes.toLocaleString('en-GB')} characters.` }
  }
  return null
}

export const sortedMilestones = (milestones: readonly Milestone[]) => [...milestones].sort((a, b) => a.year - b.year)

/**
 * The reduction the target's path asks for in a year, in % of the base year:
 * 0 in the base year, the full reduction from the target year on, straight
 * lines through the milestones in between.
 */
export function plannedPercent(target: TargetPath, year: number) {
  if (year <= target.baseYear) return 0
  if (year >= target.targetYear) return target.reductionPercent
  const points = [
    { year: target.baseYear, reductionPercent: 0 },
    ...sortedMilestones(target.milestones),
    { year: target.targetYear, reductionPercent: target.reductionPercent },
  ]
  const after = points.findIndex((point) => point.year >= year)
  const end = points[after]!
  const start = points[after - 1]!
  return start.reductionPercent + ((end.reductionPercent - start.reductionPercent) * (year - start.year)) / (end.year - start.year)
}

/** The average yearly cut the target asks for, in % of the base year */
export const yearlyPercent = (target: Pick<TargetPath, 'baseYear' | 'targetYear' | 'reductionPercent'>) =>
  target.reductionPercent / Math.max(1, target.targetYear - target.baseYear)

export const TARGET_STATUSES = ['achieved', 'on_track', 'behind', 'missed', 'no_data'] as const
export type TargetStatus = (typeof TARGET_STATUSES)[number]

export const TARGET_STATUS_LABELS: Record<TargetStatus, string> = {
  achieved: 'Achieved',
  on_track: 'On track',
  behind: 'Behind',
  missed: 'Missed',
  no_data: 'No full year yet',
}

/**
 * Where a target stands, from its latest complete year with figures (the
 * reduction reached against the base year, in %):
 *   achieved  the target's reduction is reached (also before the target year)
 *   missed    the target year is over and the reduction wasn't reached
 *   on_track  at or below the path for that year
 *   behind    above the path
 *   no_data   no complete year after the base year has figures yet
 */
export function targetStatus(target: TargetPath, latest: { year: number; reductionPercent: number } | null): TargetStatus {
  if (!latest) return 'no_data'
  // Half a tenth of a percent of tolerance: figures are rounded on screen
  const reached = (wanted: number) => latest.reductionPercent >= wanted - 0.05
  if (reached(target.reductionPercent)) return 'achieved'
  if (latest.year >= target.targetYear) return 'missed'
  return reached(plannedPercent(target, latest.year)) ? 'on_track' : 'behind'
}

/** How far towards the target's reduction a reached reduction is, 0-1 (for a progress bar) */
export const progressShare = (reachedPercent: number, targetPercent: number) =>
  Math.min(1, Math.max(0, reachedPercent / targetPercent))

/*
  Projections: where a target is heading.

  This year's estimate: the verified months so far, plus last year's other
  months scaled by how this year compares with the same months of last year.
  So a company that emits more in summer isn't judged by a winter start, and
  entries that arrive late don't count as a cut (the old app divided by the
  day of the year).

  The trend: a steady rate of change (a straight line through the logarithms
  of the complete years, least squares), with an 80% prediction range that
  widens the further it reaches. A rate never goes below zero, where a
  straight line in tonnes would (and would claim "zero emissions by 2029").
  With few years the range is wide on purpose: it says how little a short
  history tells.
*/

/** At least this many complete years before a trend is drawn */
export const TREND_MIN_YEARS = 3

/** Two-sided 80% Student t values for 1-30 degrees of freedom (then the normal 1.282) */
const T80 = [
  3.078, 1.886, 1.638, 1.533, 1.476, 1.44, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.35, 1.345, 1.341, 1.337, 1.333, 1.33, 1.328, 1.325,
  1.323, 1.321, 1.319, 1.318, 1.316, 1.315, 1.314, 1.313, 1.311, 1.31,
]
const t80 = (degrees: number) => T80[degrees - 1] ?? 1.282

/** A fitted trend, on the logarithm of the yearly values */
export type TrendFit = {
  /** Change of the logarithm per year */
  slope: number
  /** The fitted logarithm at `meanYear` */
  mean: number
  meanYear: number
  count: number
  /** Residual standard error (of the logarithms) */
  error: number
  /** Sum of squared year distances from meanYear */
  spread: number
}

/** A steady rate through the yearly values above zero; null with fewer than TREND_MIN_YEARS such years */
export function fitTrend(points: readonly { year: number; value: number }[]): TrendFit | null {
  const logs = points.filter((point) => point.value > 0).map((point) => ({ year: point.year, value: Math.log(point.value) }))
  const count = logs.length
  if (count < TREND_MIN_YEARS) return null
  const meanYear = logs.reduce((sum, point) => sum + point.year, 0) / count
  const mean = logs.reduce((sum, point) => sum + point.value, 0) / count
  let spread = 0
  let product = 0
  for (const point of logs) {
    spread += (point.year - meanYear) ** 2
    product += (point.year - meanYear) * (point.value - mean)
  }
  if (spread === 0) return null
  const slope = product / spread
  const squares = logs.reduce((sum, point) => sum + (point.value - (mean + slope * (point.year - meanYear))) ** 2, 0)
  return { slope, mean, meanYear, count, error: Math.sqrt(squares / (count - 2)), spread }
}

/** The trend's change per year in percent (negative = falling) */
export const trendYearlyPercent = (fit: TrendFit) => (Math.exp(fit.slope) - 1) * 100

/** The trend's value in a year with its 80% range */
export function trendAt(fit: TrendFit, year: number) {
  const log = fit.mean + fit.slope * (year - fit.meanYear)
  const margin = t80(fit.count - 2) * fit.error * Math.sqrt(1 + 1 / fit.count + (year - fit.meanYear) ** 2 / fit.spread)
  return { value: Math.exp(log), low: Math.exp(log - margin), high: Math.exp(log + margin) }
}

/**
 * The first year from `fromYear` in which the trend is at or below the target
 * value; null when it doesn't go down, the target is zero, or it only gets
 * there after 2100.
 */
export function trendReachYear(fit: TrendFit, targetValue: number, fromYear: number) {
  if (trendAt(fit, fromYear).value <= targetValue) return fromYear
  if (fit.slope >= 0 || targetValue <= 0) return null
  const year = Math.ceil(fit.meanYear + (Math.log(targetValue) - fit.mean) / fit.slope - 1e-9)
  return year <= TARGET_LIMITS.lastYear ? Math.max(fromYear, year) : null
}

/** Whether the trend's range in the target year lies below the target, above it, or across it */
export type TrendOutlook = 'reaches' | 'misses' | 'unclear'
export function trendOutlook(range: { low: number; high: number }, targetValue: number): TrendOutlook {
  if (range.high <= targetValue) return 'reaches'
  if (range.low > targetValue) return 'misses'
  return 'unclear'
}

/**
 * This year's whole-year estimate in kg: the months so far plus last year's
 * other months, scaled by this year against the same months of last year.
 * Null when last year's same months had nothing to compare with.
 */
export function estimateYear({ soFarKg, sameMonthsLastYearKg, lastYearKg }: { soFarKg: number; sameMonthsLastYearKg: number; lastYearKg: number }) {
  if (!(sameMonthsLastYearKg > 0)) return null
  const ratio = soFarKg / sameMonthsLastYearKg
  return soFarKg + Math.max(0, lastYearKg - sameMonthsLastYearKg) * ratio
}

export type MetricInput = { name: string; unit: string }

export function metricProblem(input: MetricInput): { field: keyof MetricInput; message: string } | null {
  const name = input.name.trim()
  const unit = input.unit.trim()
  if (!name) return { field: 'name', message: 'Give the metric a name, such as Revenue.' }
  if (name.length > METRIC_LIMITS.name) return { field: 'name', message: `Keep the name under ${METRIC_LIMITS.name} characters.` }
  if (!unit) return { field: 'unit', message: 'Give its unit, such as MYR million.' }
  if (unit.length > METRIC_LIMITS.unit) return { field: 'unit', message: `Keep the unit under ${METRIC_LIMITS.unit} characters.` }
  if (hasControlCharacters(name + unit)) return { field: 'name', message: "The name or unit has characters that can't be saved." }
  return null
}

/** A business metric's yearly value: a positive number (it divides the emissions) */
export function metricValueProblem(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 'Enter a number above 0.'
  if (value > METRIC_LIMITS.maxValue) return 'That number is too large.'
  return null
}

/** Business metrics people often use, offered in the form */
export const METRIC_SUGGESTIONS: MetricInput[] = [
  { name: 'Revenue', unit: 'MYR million' },
  { name: 'Production', unit: 'tonnes' },
  { name: 'Floor area', unit: 'm²' },
  { name: 'Employees', unit: 'full-time employees' },
]
