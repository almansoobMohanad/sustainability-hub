import { describe, expect, test } from 'vitest'
import {
  estimateYear,
  fitTrend,
  plannedPercent,
  presetMatches,
  presetValues,
  progressShare,
  sbtiPercent,
  scopesLabel,
  suggestedTargetName,
  targetProblem,
  targetStatus,
  trendAt,
  trendOutlook,
  trendReachYear,
  trendYearlyPercent,
  yearlyPercent,
  type TargetInput,
} from './targets'

const thisYear = 2026

const target = (changes: Partial<TargetInput> = {}): TargetInput => ({
  name: 'Scope 1 and 2: 42% less by 2030',
  scopes: [1, 2],
  kind: 'absolute',
  metricId: null,
  baseYear: 2022,
  targetYear: 2030,
  reductionPercent: 42,
  preset: 'custom',
  milestones: [],
  notes: null,
  ...changes,
})

describe('scopes and names', () => {
  test('scopes read naturally, in order, each once', () => {
    expect(scopesLabel([1])).toBe('Scope 1')
    expect(scopesLabel([2, 1])).toBe('Scope 1 and 2')
    expect(scopesLabel([3, 1, 2, 1])).toBe('Scope 1, 2 and 3')
  })

  test('a suggested name says what, how much and by when', () => {
    expect(suggestedTargetName(target())).toBe('Scope 1 and 2: 42% less by 2030')
    expect(suggestedTargetName(target({ kind: 'intensity', scopes: [1, 2, 3], reductionPercent: 33.6 }))).toBe(
      'Scope 1, 2 and 3 intensity: 33.6% less by 2030',
    )
  })
})

describe('the path', () => {
  test('a straight line from the base year to the target year without milestones', () => {
    const path = target()
    expect(plannedPercent(path, 2020)).toBe(0)
    expect(plannedPercent(path, 2022)).toBe(0)
    expect(plannedPercent(path, 2026)).toBeCloseTo(21)
    expect(plannedPercent(path, 2030)).toBe(42)
    expect(plannedPercent(path, 2035)).toBe(42)
    expect(yearlyPercent(path)).toBeCloseTo(5.25)
  })

  test('milestones bend it (in any order)', () => {
    const path = target({ milestones: [{ year: 2028, reductionPercent: 35 }, { year: 2024, reductionPercent: 10 }] })
    expect(plannedPercent(path, 2023)).toBeCloseTo(5)
    expect(plannedPercent(path, 2024)).toBe(10)
    expect(plannedPercent(path, 2026)).toBeCloseTo(22.5)
    expect(plannedPercent(path, 2029)).toBeCloseTo(38.5)
  })
})

describe('status', () => {
  const path = target()
  test('no complete year yet', () => {
    expect(targetStatus(path, null)).toBe('no_data')
  })
  test('on the path or below it is on track; above it is behind', () => {
    expect(targetStatus(path, { year: 2024, reductionPercent: 10.5 })).toBe('on_track')
    expect(targetStatus(path, { year: 2024, reductionPercent: 10.46 })).toBe('on_track') // rounding tolerance
    expect(targetStatus(path, { year: 2024, reductionPercent: 9 })).toBe('behind')
    expect(targetStatus(path, { year: 2024, reductionPercent: -5 })).toBe('behind')
  })
  test('reaching the reduction early is achieved; not by the target year is missed', () => {
    expect(targetStatus(path, { year: 2025, reductionPercent: 45 })).toBe('achieved')
    expect(targetStatus(path, { year: 2030, reductionPercent: 40 })).toBe('missed')
    expect(targetStatus(path, { year: 2031, reductionPercent: 42 })).toBe('achieved')
  })
  test('the progress bar stays between empty and full', () => {
    expect(progressShare(21, 42)).toBe(0.5)
    expect(progressShare(-3, 42)).toBe(0)
    expect(progressShare(50, 42)).toBe(1)
  })
})

describe('presets', () => {
  test('1.5 °C pace: 4.2% a year, 5 years ahead at least', () => {
    expect(sbtiPercent(2022, 2031)).toBe(37.8)
    expect(sbtiPercent(2000, 2040)).toBe(100)
    expect(presetValues('sbti_15', 2022, thisYear)).toEqual({ scopes: [1, 2], targetYear: 2031, reductionPercent: 37.8 })
  })

  test('halve in 10 years, net zero by 2050', () => {
    expect(presetValues('sme_climate_hub', 2023, thisYear)).toEqual({ scopes: [1, 2], targetYear: 2033, reductionPercent: 50 })
    expect(presetValues('sme_climate_hub', 2010, thisYear).targetYear).toBe(2027)
    expect(presetValues('net_zero', 2023, thisYear)).toEqual({ scopes: [1, 2, 3], targetYear: 2050, reductionPercent: 90 })
  })

  test('a target keeps a preset only while it still meets it', () => {
    const sbti = target({ preset: 'sbti_15', targetYear: 2031, reductionPercent: 37.8 })
    expect(presetMatches(sbti)).toBe(true)
    expect(presetMatches({ ...sbti, reductionPercent: 45 })).toBe(true) // faster is fine
    expect(presetMatches({ ...sbti, reductionPercent: 30 })).toBe(false)
    expect(presetMatches({ ...sbti, scopes: [1] })).toBe(false)
    expect(presetMatches({ ...sbti, kind: 'intensity' })).toBe(false)

    const hub = target({ preset: 'sme_climate_hub', baseYear: 2023, targetYear: 2033, reductionPercent: 50 })
    expect(presetMatches(hub)).toBe(true)
    expect(presetMatches({ ...hub, targetYear: 2034 })).toBe(false)

    const netZero = target({ preset: 'net_zero', scopes: [1, 2, 3], targetYear: 2050, reductionPercent: 90 })
    expect(presetMatches(netZero)).toBe(true)
    expect(presetMatches({ ...netZero, targetYear: 2055 })).toBe(false)
    expect(presetMatches(target({ reductionPercent: 1 }))).toBe(true) // custom
  })
})

describe('checks', () => {
  const problem = (changes: Partial<TargetInput>) => targetProblem(target(changes), thisYear)?.field ?? null

  test('a sound target passes', () => {
    expect(problem({})).toBeNull()
    expect(problem({ kind: 'intensity', metricId: 'm1', milestones: [{ year: 2026, reductionPercent: 20 }] })).toBeNull()
  })

  test('name, scopes and kind', () => {
    expect(problem({ name: '  ' })).toBe('name')
    expect(problem({ name: 'x'.repeat(101) })).toBe('name')
    expect(problem({ name: 'two\nlines' })).toBe('name')
    expect(problem({ scopes: [] })).toBe('scopes')
    expect(problem({ scopes: [1, 1] })).toBe('scopes')
    expect(problem({ scopes: [4 as 1] })).toBe('scopes')
    expect(problem({ kind: 'intensity' })).toBe('metricId')
    expect(problem({ metricId: 'm1' })).toBe('metricId')
  })

  test('years: the base year is complete, the target year after it and not too far', () => {
    expect(problem({ baseYear: 2026 })).toBe('baseYear')
    expect(problem({ baseYear: 1989 })).toBe('baseYear')
    expect(problem({ baseYear: 2025, targetYear: 2025 })).toBe('targetYear')
    expect(problem({ baseYear: 2020, targetYear: 2071 })).toBe('targetYear')
    expect(problem({ targetYear: 2030.5 })).toBe('targetYear')
    // A target year in the past is allowed (an earlier target the company still reports on)
    expect(problem({ baseYear: 2015, targetYear: 2020 })).toBeNull()
  })

  test('the reduction', () => {
    expect(problem({ reductionPercent: 0 })).toBe('reductionPercent')
    expect(problem({ reductionPercent: 100.1 })).toBe('reductionPercent')
    expect(problem({ reductionPercent: 12.345 })).toBe('reductionPercent')
    expect(problem({ reductionPercent: 100 })).toBeNull()
  })

  test('milestones lie between the years and grow towards the target', () => {
    expect(problem({ milestones: [{ year: 2022, reductionPercent: 5 }] })).toBe('milestones')
    expect(problem({ milestones: [{ year: 2030, reductionPercent: 5 }] })).toBe('milestones')
    expect(problem({ milestones: [{ year: 2025, reductionPercent: 42 }] })).toBe('milestones')
    expect(
      problem({ milestones: [{ year: 2025, reductionPercent: 10 }, { year: 2025, reductionPercent: 20 }] }),
    ).toBe('milestones')
    expect(
      problem({ milestones: [{ year: 2028, reductionPercent: 10 }, { year: 2025, reductionPercent: 20 }] }),
    ).toBe('milestones')
    expect(problem({ milestones: Array.from({ length: 6 }, (_, i) => ({ year: 2023 + i, reductionPercent: i + 1 })) })).toBe(
      'milestones',
    )
  })
})

describe('projections', () => {
  test("this year's estimate scales last year's other months by this year so far", () => {
    // Jan-Mar: 300 now against 400 last year (25% less); last year's other months 1,200 -> 900
    expect(estimateYear({ soFarKg: 300, sameMonthsLastYearKg: 400, lastYearKg: 1_600 })).toBeCloseTo(1_200, 9)
    // A complete year so far is the estimate itself
    expect(estimateYear({ soFarKg: 1_500, sameMonthsLastYearKg: 1_600, lastYearKg: 1_600 })).toBeCloseTo(1_500, 9)
    // Nothing to compare with: no estimate
    expect(estimateYear({ soFarKg: 300, sameMonthsLastYearKg: 0, lastYearKg: 1_600 })).toBeNull()
  })

  test('a trend needs three years above zero and fits a steady rate', () => {
    expect(fitTrend([])).toBeNull()
    expect(fitTrend([{ year: 2022, value: 100 }, { year: 2023, value: 90 }])).toBeNull()
    expect(
      fitTrend([
        { year: 2022, value: 100 },
        { year: 2023, value: 0 },
        { year: 2024, value: 81 },
      ]),
    ).toBeNull()

    // 10% less every year
    const exact = fitTrend([
      { year: 2022, value: 100 },
      { year: 2023, value: 90 },
      { year: 2024, value: 81 },
    ])!
    expect(trendYearlyPercent(exact)).toBeCloseTo(-10, 9)
    // On a perfect rate the range has no width
    const later = trendAt(exact, 2027)
    expect(later.value).toBeCloseTo(81 * 0.9 ** 3, 9)
    expect(later.low).toBeCloseTo(later.value, 9)
    expect(later.high).toBeCloseTo(later.value, 9)
    // A rate never reaches zero
    expect(trendAt(exact, 2100).value).toBeGreaterThan(0)
  })

  test("the range widens with scatter and with distance from the years it's fitted on", () => {
    const fit = fitTrend([
      { year: 2021, value: 100 },
      { year: 2022, value: 96 },
      { year: 2023, value: 82 },
      { year: 2024, value: 80 },
    ])!
    const near = trendAt(fit, 2025)
    const far = trendAt(fit, 2030)
    expect(near.low).toBeLessThan(near.value)
    expect(near.high).toBeGreaterThan(near.value)
    expect(far.high / far.low).toBeGreaterThan(near.high / near.low)
    // 4 points = 2 degrees of freedom: t = 1.886, on the logarithms
    const margin = 1.886 * fit.error * Math.sqrt(1 + 1 / 4 + (2025 - 2022.5) ** 2 / 5)
    expect(Math.log(near.high / near.value)).toBeCloseTo(margin, 9)
    expect(Math.log(near.value / near.low)).toBeCloseTo(margin, 9)
  })

  test('when the trend gets to the target, and whether the range is clear', () => {
    const falling = fitTrend([
      { year: 2022, value: 100 },
      { year: 2023, value: 90 },
      { year: 2024, value: 81 },
    ])!
    expect(trendReachYear(falling, 55, 2026)).toBe(2028) // 2026: 65.6, 2027: 59.0, 2028: 53.1
    expect(trendReachYear(falling, 70, 2026)).toBe(2026) // already below
    expect(trendReachYear(falling, 0, 2026)).toBeNull() // a rate never gets to zero
    const rising = fitTrend([
      { year: 2022, value: 80 },
      { year: 2023, value: 90 },
      { year: 2024, value: 100 },
    ])!
    expect(trendReachYear(rising, 50, 2026)).toBeNull()
    const slow = fitTrend([
      { year: 2022, value: 100 },
      { year: 2023, value: 99.99 },
      { year: 2024, value: 99.98 },
    ])!
    expect(trendReachYear(slow, 10, 2026)).toBeNull() // only after 2100

    expect(trendOutlook({ low: 10, high: 19 }, 20)).toBe('reaches')
    expect(trendOutlook({ low: 21, high: 30 }, 20)).toBe('misses')
    expect(trendOutlook({ low: 15, high: 25 }, 20)).toBe('unclear')
  })
})
