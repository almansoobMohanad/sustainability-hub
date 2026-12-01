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

test('valueForYear: the latest up to the year, else the earliest later one', () => {
  const values = [{ year: 2024 }, { year: 2022 }, { year: 2019 }]
  expect(valueForYear(values, 2026)?.year).toBe(2024)
  expect(valueForYear(values, 2023)?.year).toBe(2022)
  expect(valueForYear(values, 2019)?.year).toBe(2019)
  expect(valueForYear(values, 2010)?.year).toBe(2019)
  expect(valueForYear([], 2020)).toBeUndefined()
})

test('yearsCovered: until the next value; the first value of an own source also covers earlier years', () => {
  const years = [2024, 2020, 2023]
  expect(yearsCovered(2020, years, false)).toBe('2020 to 2022')
  expect(yearsCovered(2020, years, true)).toBe('Up to 2022')
  expect(yearsCovered(2023, years, true)).toBe('2023 only')
  expect(yearsCovered(2024, years, true)).toBe('From 2024 on')
  expect(yearsCovered(2024, [2024], false)).toBe('From 2024 on')
  expect(yearsCovered(2024, [2024], true)).toBe('All years')
})
