import { createHash } from 'node:crypto'
import { and, eq, inArray, sql, type Database } from '@hub/db'
import {
  companyFactors,
  companySettings,
  companySources,
  emissionEntries,
  emissionEntryEvents,
  emissionSources,
} from '@hub/db/schema'
import { GRID_REGIONS, isGridRegion, type ElectricityRegion, type GridRegion } from '@hub/shared/factors'
import { sourceLabel } from '@hub/shared/imports'
import { textArray } from '../reports/report-history'
import { factorValuesFor, type FactorValue } from './factor-values'
import { lockCompanyFactors } from './own-factors'
import { resolveSectorTemplates } from './sector-templates'

/*
  Changing a company's electricity grid, and moving its existing electricity
  entries to it.

  Companies created before Malaysian grid factors existed recorded their
  electricity with the UK's, which can be several times too low. An Admin picks
  the right grid, sees what would change (preview), chooses which grids'
  entries to move (so a wrong choice can be fixed later), and confirms:

  - Each chosen entry gets the new grid's source and the factor of ITS OWN year
    (the company's own value for the new grid, if it has one).
  - Verified entries go back to Pending, because their numbers changed. With
    automatic verification they're verified again automatically. Pending and
    rejected entries keep their status.
  - Every change is in the entry's history, with the old and new values.
  - The new grid's source is tracked. UK electricity stops being tracked when
    the new grid is Malaysian, unless the company set its own factor for it
    (then it's clearly there on purpose).

  Entries calculated with a company's OWN factor are never touched, and entries
  of one grid move together (there's no choice per entry).

  Nothing can differ from what the Admin saw: the preview has a token of
  everything it shows. Applying locks the entries, works it all out again and
  refuses (409) if the token is different. It's one transaction, so either
  everything changes or nothing does.
*/

const UNIT = 'kWh'

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Executor = Database | Transaction

export type ElectricityPreview = {
  region: ElectricityRegion
  currentRegion: string | null
  /** Electricity entries recorded with other grids, which could move to the new one */
  grids: {
    region: GridRegion
    source: string
    entries: number
    verified: number
    /** Without rejected entries (they don't count in any total) */
    kwh: number
    currentKg: number
    newKg: number
  }[]
  /** The new grid's source will be added to the company's sources */
  startsTracking: boolean
  /** UK electricity will be removed from them */
  stopsTrackingUk: boolean
  /** Verified entries that move: back to Pending (true), or verified again automatically (false) */
  requireVerification: boolean
  /** Send it back to apply exactly this */
  token: string
}

type Factor = Pick<FactorValue, 'year' | 'kgCo2ePerUnit' | 'origin' | 'reference'>
type Plan = { target: string | undefined; grids: Partial<Record<GridRegion, string>>; factors: Map<number, Factor> }

/** The entries that can move: recorded with a built-in factor of another grid */
const movable = (companyId: string, sourceIds: string[]) => sql`
  e.organization_id = ${companyId}
  and e.source_id = any(${textArray(sourceIds)}::uuid[])
  and e.unit = ${UNIT}
  and e.factor_origin <> 'company'`

/** One row per reporting year that has a factor, from ONE parameter */
const factorRows = (factors: Plan['factors']) => sql`
  jsonb_to_recordset(${JSON.stringify(
    [...factors].map(([year, factor]) => ({
      year,
      value: factor.kgCo2ePerUnit,
      factor_year: factor.year,
      origin: factor.origin,
      reference: factor.reference,
    })),
  )}::jsonb) as f(year int, value numeric, factor_year int, origin text, reference text)`

const otherSources = ({ target, grids }: Plan) => Object.values(grids).filter((id) => id !== target)

/** The grids' sources, and the new grid's factor for every year that has entries to move */
async function makePlan(db: Database, companyId: string, region: ElectricityRegion): Promise<Plan> {
  const { grids } = await resolveSectorTemplates(db)
  const plan: Plan = { target: isGridRegion(region) ? grids[region] : undefined, grids, factors: new Map() }
  const { target } = plan
  if (!target) return plan

  const { rows } = await db.execute<{ year: number }>(sql`
    select distinct e.reporting_year as year from ${emissionEntries} e where ${movable(companyId, otherSources(plan))}`)
  for (const { year } of rows) {
    const values = (await factorValuesFor(db, companyId, [target], year)).get(target) ?? []
    const factor = values.find((value) => value.unit === UNIT)
    if (factor) plan.factors.set(year, factor)
  }
  return plan
}

/** What applying the plan would do right now (one query at a time, so it can run inside a transaction) */
async function readPreview(
  db: Executor,
  companyId: string,
  region: ElectricityRegion,
  plan: Plan,
): Promise<ElectricityPreview> {
  const gridIds = Object.values(plan.grids)
  const sources = await db
    .select({
      id: emissionSources.id,
      category: emissionSources.category,
      name: emissionSources.name,
      tracked: sql<boolean>`${companySources.sourceId} is not null`,
      // The company set its own factor for it
      ownValue: sql<boolean>`exists (select 1 from ${companyFactors} v
        where v.organization_id = ${companyId} and v.source_id = ${emissionSources.id})`,
    })
    .from(emissionSources)
    .leftJoin(
      companySources,
      and(eq(companySources.sourceId, emissionSources.id), eq(companySources.organizationId, companyId)),
    )
    .where(inArray(emissionSources.id, gridIds))
  const byId = new Map(sources.map((source) => [source.id, source]))

  const [settings] = await db
    .select({ region: companySettings.electricityRegion, requireVerification: companySettings.requireVerification })
    .from(companySettings)
    .where(eq(companySettings.organizationId, companyId))
  const requireVerification = settings?.requireVerification ?? true

  type Totals = {
    source_id: string
    entries: number
    verified: number
    without_factor: number
    kwh: string
    current_kg: string
    new_kg: string
  }
  const totals = plan.target
    ? (
        await db.execute<Totals>(sql`
          select e.source_id,
                 count(*)::int as entries,
                 (count(*) filter (where e.status = 'verified'))::int as verified,
                 (count(*) filter (where f.year is null))::int as without_factor,
                 coalesce(sum(e.amount) filter (where e.status <> 'rejected'), 0)::text as kwh,
                 coalesce(sum(e.co2e_kg) filter (where e.status <> 'rejected'), 0)::text as current_kg,
                 coalesce(sum(round(e.amount * f.value, 6)) filter (where e.status <> 'rejected'), 0)::text as new_kg
            from ${emissionEntries} e
            left join ${factorRows(plan.factors)} on f.year = e.reporting_year
           where ${movable(companyId, otherSources(plan))}
           group by e.source_id
           order by e.source_id`)
      ).rows
    : []

  const target = plan.target ? byId.get(plan.target) : undefined
  const uk = plan.grids.uk ? byId.get(plan.grids.uk) : undefined
  const preview = {
    region,
    currentRegion: settings?.region ?? null,
    grids: GRID_REGIONS.flatMap((grid) => {
      const row = totals.find((total) => total.source_id === plan.grids[grid])
      const source = row && byId.get(row.source_id)
      if (!row || !source) return []
      return [
        {
          region: grid,
          source: sourceLabel(source),
          entries: row.entries,
          verified: row.verified,
          kwh: Number(row.kwh),
          currentKg: Number(row.current_kg),
          newKg: Number(row.new_kg),
        },
      ]
    }),
    startsTracking: Boolean(target && !target.tracked),
    stopsTrackingUk: Boolean(target && uk && target.id !== uk.id && uk.tracked && !uk.ownValue),
    requireVerification,
  }
  // The exact numbers (as text) and the factors, so even a tiny difference changes the token
  const token = createHash('sha256')
    .update(JSON.stringify([preview, totals, [...plan.factors].sort(([a], [b]) => a - b)]))
    .digest('base64url')
  return { ...preview, token }
}

export async function previewElectricity(db: Database, companyId: string, region: ElectricityRegion) {
  return readPreview(db, companyId, region, await makePlan(db, companyId, region))
}

export type ApplyResult =
  | { ok: true; moved: number; reopened: number }
  | { ok: false; reason: 'changed' | 'too_many_sources' | 'nothing_to_move' }

export async function applyElectricity(
  db: Database,
  {
    companyId,
    actorId,
    region,
    move,
    token,
    maxTracked,
  }: {
    companyId: string
    actorId: string
    region: ElectricityRegion
    move: GridRegion[]
    token: string
    maxTracked: number
  },
): Promise<ApplyResult> {
  // Before the transaction: it then needs only one connection. If a factor or
  // a year changes in between, the token doesn't match and nothing happens.
  const plan = await makePlan(db, companyId, region)

  return db.transaction(async (tx): Promise<ApplyResult> => {
    await lockCompanyFactors(tx, companyId)
    const moving = move.flatMap((grid) => plan.grids[grid] ?? []).filter((id) => id !== plan.target)

    // Nobody can verify, edit or delete these entries until this is done. Always
    // in the same order, so two of these can't wait for each other.
    let ids: string[] = []
    if (plan.target && moving.length > 0) {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select e.id from ${emissionEntries} e where ${movable(companyId, moving)} order by e.id for update`)
      ids = rows.map((row) => row.id)
    }

    const preview = await readPreview(tx, companyId, region, plan)
    if (preview.token !== token) return { ok: false, reason: 'changed' }
    const chosen = preview.grids.filter((grid) => move.includes(grid.region))
    if (chosen.length !== new Set(move).size) return { ok: false, reason: 'nothing_to_move' }

    // The company's sources
    if (preview.startsTracking) {
      const [tracked] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(companySources)
        .where(eq(companySources.organizationId, companyId))
      if (tracked.total - (preview.stopsTrackingUk ? 1 : 0) >= maxTracked) return { ok: false, reason: 'too_many_sources' }
    }
    if (preview.stopsTrackingUk && plan.grids.uk) {
      await tx
        .delete(companySources)
        .where(and(eq(companySources.organizationId, companyId), eq(companySources.sourceId, plan.grids.uk)))
    }
    if (plan.target) {
      await tx
        .insert(companySources)
        .values({ organizationId: companyId, sourceId: plan.target, defaultUnit: UNIT, addedBy: actorId })
        .onConflictDoNothing()
    }
    await tx
      .insert(companySettings)
      .values({ organizationId: companyId, electricityRegion: region })
      .onConflictDoUpdate({ target: companySettings.organizationId, set: { electricityRegion: region } })

    if (!plan.target || ids.length === 0) return { ok: true, moved: 0, reopened: 0 }
    return moveEntries(tx, { companyId, actorId, region, plan, ids, requireVerification: preview.requireVerification })
  })
}

/** Moves the (locked) entries and writes their history: three statements, whatever their number */
async function moveEntries(
  tx: Transaction,
  {
    companyId,
    actorId,
    region,
    plan,
    ids,
    requireVerification,
  }: {
    companyId: string
    actorId: string
    region: ElectricityRegion
    plan: Plan
    ids: string[]
    requireVerification: boolean
  },
): Promise<ApplyResult> {
  // Exactly the locked entries: one added a moment ago wasn't in the preview
  const these = sql`e.organization_id = ${companyId} and e.id = any(${textArray(ids)}::uuid[])`

  // First the history, while the entries still have their old values
  await tx.execute(sql`
    insert into ${emissionEntryEvents} (organization_id, entry_id, action, actor_id, details, created_at)
    select e.organization_id, e.id, 'updated', ${actorId}::uuid,
           jsonb_build_object(
             'electricityRegion', ${region}::text,
             'changes', jsonb_build_object(
               'source', jsonb_build_object(
                 'from', old.category || ' · ' || old.name,
                 'to', new.category || ' · ' || new.name),
               'factor', jsonb_build_object(
                 'from', jsonb_build_object('origin', e.factor_origin, 'year', e.factor_year, 'value', e.kg_co2e_per_unit),
                 'to', jsonb_build_object('origin', f.origin, 'year', f.factor_year, 'value', f.value)),
               'co2eKg', jsonb_build_object('from', e.co2e_kg, 'to', round(e.amount * f.value, 6)))),
           now()
      from ${emissionEntries} e
      join ${factorRows(plan.factors)} on f.year = e.reporting_year
      join ${emissionSources} old on old.id = e.source_id
      join ${emissionSources} new on new.id = ${plan.target}::uuid
     where ${these}`)

  // Then what happens to the verified ones (a moment later, so the order is clear)
  const reopened = await tx.execute(sql`
    insert into ${emissionEntryEvents} (organization_id, entry_id, action, actor_id, details, created_at)
    select e.organization_id, e.id,
           ${requireVerification ? 'reopened' : 'verified'}::text,
           ${requireVerification ? actorId : null}::uuid,
           ${JSON.stringify(requireVerification ? { electricityRegion: region } : { automatic: true })}::jsonb,
           now() + interval '1 millisecond'
      from ${emissionEntries} e
     where ${these} and e.status = 'verified'`)

  const moved = await tx.execute(sql`
    update ${emissionEntries} e set
           source_id = ${plan.target}::uuid,
           factor_year = f.factor_year,
           factor_origin = f.origin,
           factor_reference = f.reference,
           kg_co2e_per_unit = f.value,
           co2e_kg = round(e.amount * f.value, 6),
           updated_at = now(),
           status = case when e.status = 'verified' and ${requireVerification}::boolean then 'pending' else e.status end,
           reviewed_by = case when e.status = 'verified' then null else e.reviewed_by end,
           reviewed_at = case
             when e.status <> 'verified' then e.reviewed_at
             when ${requireVerification}::boolean then null
             else now()
           end
      from ${factorRows(plan.factors)}
     where f.year = e.reporting_year and ${these}`)

  // Can't happen (a year without a factor changes the token), but never leave it half done
  if (moved.rowCount !== ids.length) throw new Error(`Moved ${moved.rowCount} of ${ids.length} electricity entries`)
  return { ok: true, moved: ids.length, reopened: requireVerification ? (reopened.rowCount ?? 0) : 0 }
}
