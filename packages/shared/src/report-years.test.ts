import { expect, test } from 'vitest'
import { reportYears } from './report-years'

const thisYear = 2026

test('this year and the 5 before it, newest first', () => {
  expect(reportYears([], 2026, thisYear)).toEqual([2026, 2025, 2024, 2023, 2022, 2021])
})

test('plus older saved years and the chosen one; never a future year', () => {
  expect(reportYears([2018, 2024, 2030], 2015, thisYear)).toEqual([2026, 2025, 2024, 2023, 2022, 2021, 2018, 2015])
})
