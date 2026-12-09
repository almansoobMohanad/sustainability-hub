import { z } from '@hono/zod-openapi'
import { and, eq, inArray, sql, type Database } from '@hub/db'
import { companyFactors, emissionFactors, factorSets } from '@hub/db/schema'
import { FACTOR_ORIGINS, isFactorOrigin, valueForYear, type FactorOrigin } from '@hub/shared/factors'

/*
  "What is the factor for this source, for reporting year Y?" The ONE place
  that decides it: forms, imports, entries and the source lists all ask here.

  The CLOSEST YEAR wins, among the company's OWN values and the built-in
  factors of the source + unit together (manager's feedback 2026-12-09: own
  2017-2021 with built-in 2022-2024 used own 2021 for 2023, and built-in 2022
  for 2016):
  1. a value for year Y itself, the company's own before the built-in one;
  2. otherwise the latest EARLIER year (not published yet, or no longer
     published); an own value wins a tie;
  3. only if there is none, the earliest LATER year; an own value wins a tie.
  (A company's own source has no built-in factor, so only its own values count.)

  Where the value comes from and its year are always returned (and stored with
  entries), so the app never hides a fallback. Own values are looked up for ONE
  company, the one asking: pass its id, or null for the built-in factors only.
*/

export const FactorValueSchema = z
  .object({
    unit: z.string().openapi({ example: 'litres' }),
    kgCo2ePerUnit: z.number().openapi({ example: 2.57082 }),
    /** The year the value is for (can differ from the requested year) */
    year: z.number().int(),
    /** A built-in library, or the company's own value */
    origin: z.enum(FACTOR_ORIGINS),
    /** Own values: where the value comes from (the evidence); null for built-in factors */
    reference: z.string().nullable(),
  })
  .openapi('FactorValue')

export type FactorValue = z.infer<typeof FactorValueSchema>

/*
  Units in a natural order for people (fuel bills in litres or kWh come first,
  tonnes and GJ later), instead of the alphabetical order the query returns.
*/
const UNIT_ORDER = [
  'kWh',
  'litres',
  'kWh (Gross CV)',
  'kWh (Net CV)',
  'cubic metres',
  'million litres',
  'kg',
  'tonnes',
  'GJ',
  'km',
  'miles',
  'passenger.km',
  'tonne.km',
  'Room per night',
  'per FTE Working Hour',
]
const unitRank = (unit: string) => {
  const rank = UNIT_ORDER.indexOf(unit)
  return rank < 0 ? UNIT_ORDER.length : rank
}

const originOf = (libraryCode: string): FactorOrigin => (isFactorOrigin(libraryCode) ? libraryCode : 'uk-ghg')

/** The built-in factors (the same for every company) */
async function builtInValues(db: Database, sourceIds: string[], year: number) {
  return db
    .selectDistinctOn([emissionFactors.sourceId, emissionFactors.unit], {
      sourceId: emissionFactors.sourceId,
      unit: emissionFactors.unit,
      kgCo2ePerUnit: emissionFactors.kgCo2ePerUnit,
      year: factorSets.year,
      library: factorSets.libraryCode,
    })
    .from(emissionFactors)
    .innerJoin(factorSets, sql`${factorSets.id} = ${emissionFactors.factorSetId}`)
    .where(inArray(emissionFactors.sourceId, sourceIds))
    .orderBy(
      emissionFactors.sourceId,
      emissionFactors.unit,
      // Prefer years up to Y, and among those the closest (= latest); then the closest later year
      sql`(${factorSets.year} <= ${year}) desc`,
      sql`abs(${factorSets.year} - ${year})`,
    )
}

/** One company's own value per source + unit that is closest to year Y (the same order as builtInValues) */
async function ownValues(db: Database, companyId: string, sourceIds: string[], year: number) {
  return db
    .selectDistinctOn([companyFactors.sourceId, companyFactors.unit], {
      sourceId: companyFactors.sourceId,
      unit: companyFactors.unit,
      kgCo2ePerUnit: companyFactors.kgCo2ePerUnit,
      year: companyFactors.year,
      reference: companyFactors.reference,
    })
    .from(companyFactors)
    .where(and(eq(companyFactors.organizationId, companyId), inArray(companyFactors.sourceId, sourceIds)))
    .orderBy(
      companyFactors.sourceId,
      companyFactors.unit,
      sql`(${companyFactors.year} <= ${year}) desc`,
      sql`abs(${companyFactors.year} - ${year})`,
    )
}

/**
 * Factor values for many sources at once (two queries, whatever their number):
 * sourceId -> values, units in display order. `companyId`: whose own values
 * count; null = built-in factors only.
 */
export async function factorValuesFor(db: Database, companyId: string | null, sourceIds: string[], year: number) {
  const bySource = new Map<string, FactorValue[]>()
  if (sourceIds.length === 0) return bySource

  const [builtIn, own] = await Promise.all([
    builtInValues(db, sourceIds, year),
    companyId ? ownValues(db, companyId, sourceIds, year) : [],
  ])
  // Each query gave the closest value of its kind; per source + unit the closer of
  // the two wins. Own values come first, so they win ties (valueForYear keeps the first).
  const candidates = new Map<string, Map<string, FactorValue[]>>()
  const add = (sourceId: string, value: FactorValue) => {
    const byUnit = candidates.get(sourceId) ?? new Map<string, FactorValue[]>()
    byUnit.set(value.unit, [...(byUnit.get(value.unit) ?? []), value])
    candidates.set(sourceId, byUnit)
  }
  for (const { sourceId, ...value } of own) add(sourceId, { ...value, origin: 'company' })
  for (const { sourceId, library, ...value } of builtIn) add(sourceId, { ...value, origin: originOf(library), reference: null })
  for (const [sourceId, byUnit] of candidates) {
    const values = [...byUnit.values()].map((options) => valueForYear(options, year)!)
    bySource.set(sourceId, values.sort((a, b) => unitRank(a.unit) - unitRank(b.unit)))
  }
  return bySource
}

/** The units a source has in any year, own values included (to validate a chosen default unit) */
export async function unitsFor(db: Database, companyId: string, sourceIds: string[]) {
  const [builtIn, own] = await Promise.all([
    db
      .selectDistinct({ sourceId: emissionFactors.sourceId, unit: emissionFactors.unit })
      .from(emissionFactors)
      .where(inArray(emissionFactors.sourceId, sourceIds)),
    db
      .selectDistinct({ sourceId: companyFactors.sourceId, unit: companyFactors.unit })
      .from(companyFactors)
      .where(and(eq(companyFactors.organizationId, companyId), inArray(companyFactors.sourceId, sourceIds))),
  ])
  const rows = [...builtIn, ...own]
  const bySource = new Map<string, Set<string>>()
  for (const row of rows) {
    const units = bySource.get(row.sourceId) ?? new Set<string>()
    units.add(row.unit)
    bySource.set(row.sourceId, units)
  }
  return bySource
}
