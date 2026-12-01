import { z } from '@hono/zod-openapi'
import { and, eq, inArray, or, sql, type Database } from '@hub/db'
import { companyFactors, emissionFactors, emissionSources, factorSets } from '@hub/db/schema'
import { FACTOR_ORIGINS, isFactorOrigin, type FactorOrigin } from '@hub/shared/factors'

/*
  "What is the factor for this source, for reporting year Y?" The ONE place
  that decides it: forms, imports, entries and the source lists all ask here.

  1. The company's OWN value for the source + unit, if it has one for year Y or
     earlier (the latest of those): an own value applies from its year on, until
     a newer own value. Years before the first own value keep the built-in
     factor. (A company's own source has no built-in factor, so for it the
     earliest own value also covers the years before it.)
  2. Otherwise the built-in factor of year Y. If that year has none (not
     published yet, or no longer published), the latest EARLIER year; only if
     there is none, the earliest later one.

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

/** One company's own values that apply in year Y */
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
    .innerJoin(emissionSources, eq(emissionSources.id, companyFactors.sourceId))
    .where(
      and(
        eq(companyFactors.organizationId, companyId),
        inArray(companyFactors.sourceId, sourceIds),
        // Later years count only for the company's own sources (a built-in source has its own factor until then)
        or(sql`${companyFactors.year} <= ${year}`, eq(emissionSources.organizationId, companyId)),
      ),
    )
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
  for (const { sourceId, ...value } of own) {
    bySource.set(sourceId, [...(bySource.get(sourceId) ?? []), { ...value, origin: 'company' }])
  }
  for (const { sourceId, library, ...value } of builtIn) {
    const values = bySource.get(sourceId) ?? []
    if (values.some((existing) => existing.unit === value.unit)) continue // the company's own value wins
    bySource.set(sourceId, [...values, { ...value, origin: originOf(library), reference: null }])
  }
  for (const values of bySource.values()) values.sort((a, b) => unitRank(a.unit) - unitRank(b.unit))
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
