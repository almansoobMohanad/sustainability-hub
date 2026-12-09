/*
  The years the yearly reports (SEDG, ESG Ready) offer in their Year menu: this
  year and the 5 before it, plus any older year that already has a saved
  report (manager's feedback 2026-12-09: SEDG only offered years with verified
  entries, so 2025 couldn't be chosen; ESG Ready only this and last year).
*/

/** How many years before this one the menu always offers */
export const REPORT_YEARS_BACK = 5

/** Newest first; never a future year. `chosen` (the one on screen, e.g. from a link) is always included */
export function reportYears(saved: number[], chosen: number, thisYear = new Date().getFullYear()) {
  const years = new Set([...Array.from({ length: REPORT_YEARS_BACK + 1 }, (_, index) => thisYear - index), chosen, ...saved])
  return [...years].filter((year) => year <= thisYear).sort((a, b) => b - a)
}
