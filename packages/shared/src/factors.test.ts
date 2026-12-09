import { expect, test } from 'vitest'
import {
  ELECTRICITY_REGIONS,
  ELECTRICITY_REGION_LABELS,
  GRID_REGIONS,
  GRID_SOURCES,
  factorLabel,
  factorWarning,
  isElectricityRegion,
  isFactorOrigin,
  isGridRegion,
  tidyText,
  valueForYear,
  yearsCovered,
} from './factors'

test('labels say where a factor comes from', () => {
  expect(factorLabel('uk-ghg', 2025)).toBe('UK 2025')
  expect(factorLabel('my-grid', 2024)).toBe('Malaysia 2024')
  expect(factorLabel('company', 2024)).toBe('Own 2024')
  expect(isFactorOrigin('company')).toBe(true)
  expect(isFactorOrigin('somewhere')).toBe(false)
})

test('every grid has its own built-in source; "Another country" has none', () => {
  expect(new Set(GRID_REGIONS.map((region) => GRID_SOURCES[region].key)).size).toBe(GRID_REGIONS.length)
  expect(ELECTRICITY_REGIONS.filter((region) => !isGridRegion(region))).toEqual(['other'])
  for (const region of ELECTRICITY_REGIONS) expect(ELECTRICITY_REGION_LABELS[region]).toBeTruthy()
  expect(isElectricityRegion('mars')).toBe(false)
})

test('unusual values get a warning: zero, far from the built-in factor, or very high', () => {
  expect(factorWarning(0, 'kWh', 0.74)).toMatch(/no emissions/)
  expect(factorWarning(0.5, 'kWh', 0.74)).toBeNull()
  // Malaysian grid instead of the UK's: a real difference, not a typo
  expect(factorWarning(0.74, 'kWh', 0.20705)).toBeNull()
  // Grams instead of kilograms, per MWh instead of per kWh
  expect(factorWarning(740, 'kWh', 0.74)).toMatch(/10 times/)
  expect(factorWarning(0.0007, 'kWh', 0.74)).toMatch(/10 times/)
  // Nothing built in to compare with
  expect(factorWarning(740, 'kWh', null)).toMatch(/unusually high/)
  expect(factorWarning(1924, 'kg', null)).toBeNull() // refrigerants really are this high
})

test('text is stored with single spaces and none at the ends', () => {
  expect(tidyText('  Solar   panels \n supplier ')).toBe('Solar panels supplier')
})

test('valueForYear: that year, else the latest earlier one, else the earliest later one', () => {
  const values = [{ year: 2024 }, { year: 2022 }, { year: 2019 }]
  expect(valueForYear(values, 2026)?.year).toBe(2024)
  expect(valueForYear(values, 2023)?.year).toBe(2022)
  expect(valueForYear(values, 2019)?.year).toBe(2019)
  expect(valueForYear(values, 2010)?.year).toBe(2019)
  expect(valueForYear([], 2020)).toBeUndefined()
})

test("valueForYear: the manager's case (own 2017-2021, built-in 2022-2024); own values first win ties", () => {
  const own = [2017, 2018, 2019, 2020, 2021].map((year) => ({ year, origin: 'company' }))
  const builtIn = [2022, 2023, 2024].map((year) => ({ year, origin: 'my-grid' }))
  const used = (year: number) => {
    const value = valueForYear([...own, ...builtIn], year)!
    return `${value.origin} ${value.year}`
  }
  expect(used(2016)).toBe('company 2017')
  expect(used(2019)).toBe('company 2019')
  expect(used(2022)).toBe('my-grid 2022')
  expect(used(2026)).toBe('my-grid 2024')
  expect(valueForYear([{ year: 2022, origin: 'company' }, { year: 2022, origin: 'my-grid' }], 2022)?.origin).toBe('company')
  expect(valueForYear([{ year: 2020, origin: 'company' }, { year: 2020, origin: 'uk-ghg' }], 2023)?.origin).toBe('company')
  expect(valueForYear([{ year: 2024, origin: 'company' }, { year: 2024, origin: 'uk-ghg' }], 2010)?.origin).toBe('company')
})

test('yearsCovered: until the next year with any value; before it too when no value is older', () => {
  // Own source: only own years
  expect(yearsCovered(2020, [2024, 2023])).toBe('Up to 2022')
  expect(yearsCovered(2023, [2020, 2024])).toBe('2023 only')
  expect(yearsCovered(2024, [2020, 2023])).toBe('From 2024 on')
  expect(yearsCovered(2024, [])).toBe('All years')
  // Built-in source: own 2017 and 2021, built-in 2022 to 2024
  expect(yearsCovered(2017, [2021, 2022, 2023, 2024])).toBe('Up to 2020')
  expect(yearsCovered(2021, [2017, 2022, 2023, 2024])).toBe('2021 only')
  // Built-in 2019 to 2026, own 2024 (also a built-in year: the own one wins it)
  expect(yearsCovered(2024, [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026])).toBe('2024 only')
  expect(yearsCovered(2027, [2019, 2026])).toBe('From 2027 on')
})
