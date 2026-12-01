import type { FactorLibraryResult } from '@hub/db'

/** One log line about the built-in factor libraries, for startup (index.ts) and deploys (tools/migrate.ts) */
export function describeLibraries(result: Extract<FactorLibraryResult, { loaded: true }>, milliseconds: number) {
  const changed = result.libraries.filter((library) => library.reloadedYears.length > 0 || library.sourcesReloaded)
  if (changed.length > 0) {
    const what = changed.map((library) => `${library.library} ${library.reloadedYears.join(', ') || '(sources only)'}`)
    return `Emission factors loaded: ${what.join('; ')} in ${milliseconds} ms.`
  }
  const years = result.libraries.map((library) => `${library.library} ${library.years[0]}-${library.years.at(-1)}`)
  return `Emission factors are up to date (${years.join(', ')}).`
}
