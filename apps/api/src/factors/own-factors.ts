import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, isNotNull, or, sql, type Database } from '@hub/db'
import {
  companyFactorEvents,
  companyFactors,
  companySources,
  emissionEntries,
  emissionFactors,
  emissionSources,
  factorSets,
  users,
} from '@hub/db/schema'
import { isFactorOrigin, OWN_FACTOR_LIMITS, type FactorOrigin } from '@hub/shared/factors'
import { normalizeLabel, sourceLabel } from '@hub/shared/imports'

/*
  A company's own emission sources and factor values.

  - Own source: only its company can see or use it. One scope and one unit,
    fixed once created (existing entries depend on both); name and category can
    change. It always keeps at least one value.
  - Own value: for an own source, or instead of a built-in factor (only in units
    the built-in source has). Which value applies in which year is decided in
    factor-values.ts.
  - "Archived" = an own source the company no longer tracks. Nothing is lost:
    tracking it again restores it. A source used by entries can't be deleted.
  - Existing entries never change: they store the factor they were calculated with.
  - Every change adds a row to company_factor_events, in the same transaction.

  Changes to one company's factors run one at a time (lockCompanyFactors), so
  limits and "keep at least one value" can't be bypassed by two requests at once.

  Every query is limited to the caller's company: `companyId` always comes from
  requireCompany, never from the request.
*/

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Reader = Pick<Database, 'select' | 'selectDistinct'>

/** Own sources come after the built-in ones of their scope */
const OWN_SORT_ORDER = 1_000_000
const HISTORY_PAGE = 20

/** A request the rules don't allow; nothing was changed */
export type Refusal = { refused: { status: 400 | 404 | 409; code: string; message: string } }
const refuse = (status: 400 | 404 | 409, code: string, message: string): Refusal => ({ refused: { status, code, message } })
const unknownSource = refuse(404, 'not_found', 'This emission source does not exist.')
const notTracked = refuse(409, 'source_not_tracked', 'Your company does not track this source. Add or restore it first.')

/** Held until the transaction ends: one change to a company's factors (or electricity) at a time */
export async function lockCompanyFactors(tx: Transaction, companyId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub:company-factors:${companyId}`}, 0))`)
}

/** Sources the company may see: the built-in ones and its own */
export const visibleTo = (companyId: string) =>
  or(isNotNull(emissionSources.libraryCode), eq(emissionSources.organizationId, companyId))

async function findSource(db: Reader, companyId: string, sourceId: string) {
  const [row] = await db
    .select({
      id: emissionSources.id,
      scope: emissionSources.scope,
      category: emissionSources.category,
      name: emissionSources.name,
      own: sql<boolean>`${emissionSources.organizationId} is not null`,
      tracked: sql<boolean>`${companySources.sourceId} is not null`,
    })
    .from(emissionSources)
    .leftJoin(
      companySources,
      and(eq(companySources.sourceId, emissionSources.id), eq(companySources.organizationId, companyId)),
    )
    .where(and(eq(emissionSources.id, sourceId), visibleTo(companyId)))
  return row
}

type EventDetails = Record<string, unknown>

/** Adds history rows. They get increasing times, so the order is clear even within one change */
async function addEvents(
  tx: Transaction,
  { companyId, actorId, sourceId }: { companyId: string; actorId: string; sourceId: string | null },
  events: { action: string; details: EventDetails }[],
) {
  await tx.insert(companyFactorEvents).values(
    events.map((event, index) => ({
      organizationId: companyId,
      sourceId,
      actorId,
      ...event,
      createdAt: sql`now() + make_interval(secs => ${index / 1000})`,
    })),
  )
}

/** Is "Category · Name" already used, by a built-in source or another of the company's own? (imports match on it) */
async function labelTaken(tx: Reader, companyId: string, source: { category: string; name: string }, exceptId?: string) {
  const label = normalizeLabel(sourceLabel(source))
  const [builtIn] = await tx
    .select({ id: emissionSources.id })
    .from(emissionSources)
    .where(
      and(
        isNotNull(emissionSources.libraryCode),
        sql`lower(${emissionSources.category} || ' · ' || ${emissionSources.name}) in (${label}, ${sourceLabel(source).toLowerCase()})`,
      ),
    )
    .limit(1)
  if (builtIn) return true
  const own = await tx
    .select({ id: emissionSources.id, category: emissionSources.category, name: emissionSources.name })
    .from(emissionSources)
    .where(eq(emissionSources.organizationId, companyId))
  return own.some((other) => other.id !== exceptId && normalizeLabel(sourceLabel(other)) === label)
}

const nameTaken = refuse(
  409,
  'name_taken',
  'There is already a source with this category and name. Choose another name (archived sources count too).',
)

export type OwnValue = { year: number; kgCo2ePerUnit: number; reference: string; notes: string | null }
/** A new own source with its first factor, or its first few years of factors (different years) */
export type NewOwnSource = { scope: number; category: string; name: string; unit: string; values: OwnValue[] }

export async function createOwnSource(
  db: Database,
  { companyId, actorId, source, maxTracked }: { companyId: string; actorId: string; source: NewOwnSource; maxTracked: number },
): Promise<{ id: string } | Refusal> {
  const { values, ...fields } = source
  return db.transaction(async (tx) => {
    await lockCompanyFactors(tx, companyId)
    const [[own], [tracked]] = [
      await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(emissionSources)
        .where(eq(emissionSources.organizationId, companyId)),
      await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(companySources)
        .where(eq(companySources.organizationId, companyId)),
    ]
    if (own.total >= OWN_FACTOR_LIMITS.sources) {
      return refuse(
        400,
        'too_many_own_sources',
        `A company can have up to ${OWN_FACTOR_LIMITS.sources} sources of its own. Delete archived ones you never used first.`,
      )
    }
    if (tracked.total >= maxTracked) {
      return refuse(
        400,
        'too_many_sources',
        `A company can track up to ${maxTracked} emission sources. Remove some you don't use first.`,
      )
    }
    if (await labelTaken(tx, companyId, fields)) return nameTaken

    const id = randomUUID()
    await tx.insert(emissionSources).values({
      id,
      organizationId: companyId,
      key: id,
      scope: fields.scope,
      category: fields.category,
      path: [fields.name],
      name: fields.name,
      sortOrder: OWN_SORT_ORDER,
    })
    await tx
      .insert(companySources)
      .values({ organizationId: companyId, sourceId: id, defaultUnit: fields.unit, addedBy: actorId })
    await tx
      .insert(companyFactors)
      .values(values.map((value) => ({ organizationId: companyId, sourceId: id, unit: fields.unit, ...value, updatedBy: actorId })))
    await addEvents(tx, { companyId, actorId, sourceId: id }, [
      { action: 'source_added', details: { source: sourceLabel(fields), scope: fields.scope, unit: fields.unit } },
      ...byYear(values).map(({ year, ...to }) => ({ action: 'factor_added', details: { unit: fields.unit, year, to } })),
    ])
    return { id }
  })
}

export async function renameOwnSource(
  db: Database,
  {
    companyId,
    actorId,
    sourceId,
    ...names
  }: { companyId: string; actorId: string; sourceId: string; category: string; name: string },
): Promise<{ id: string } | Refusal> {
  return db.transaction(async (tx) => {
    await lockCompanyFactors(tx, companyId)
    const source = await findSource(tx, companyId, sourceId)
    if (!source?.own) return unknownSource
    const [from, to] = [sourceLabel(source), sourceLabel(names)]
    if (from === to) return { id: sourceId }
    if (await labelTaken(tx, companyId, names, sourceId)) return nameTaken
    await tx
      .update(emissionSources)
      .set({ ...names, path: [names.name] })
      .where(and(eq(emissionSources.id, sourceId), eq(emissionSources.organizationId, companyId)))
    await addEvents(tx, { companyId, actorId, sourceId }, [{ action: 'source_renamed', details: { from, to } }])
    return { id: sourceId }
  })
}

/** Deletes an own source nobody used (archived or not); its history stays */
export async function deleteOwnSource(
  db: Database,
  { companyId, actorId, sourceId }: { companyId: string; actorId: string; sourceId: string },
): Promise<{ deleted: true } | Refusal> {
  return db.transaction(async (tx) => {
    await lockCompanyFactors(tx, companyId)
    /*
      Lock the row first: an entry being added right now holds a key lock on its
      source, so this waits for it, and the check below then sees that entry.
    */
    const [source] = await tx
      .select({ category: emissionSources.category, name: emissionSources.name, scope: emissionSources.scope })
      .from(emissionSources)
      .where(and(eq(emissionSources.id, sourceId), eq(emissionSources.organizationId, companyId)))
      .for('update')
    if (!source) return unknownSource
    const [used] = await tx
      .select({ id: emissionEntries.id })
      .from(emissionEntries)
      .where(and(eq(emissionEntries.sourceId, sourceId), eq(emissionEntries.organizationId, companyId)))
      .limit(1)
    if (used) {
      return refuse(409, 'source_used', "This source has entries, so it can't be deleted. You can archive it instead.")
    }
    await tx
      .delete(companySources)
      .where(and(eq(companySources.organizationId, companyId), eq(companySources.sourceId, sourceId)))
    // Its values go with it (on delete cascade); earlier history rows keep their details
    await tx
      .delete(emissionSources)
      .where(and(eq(emissionSources.id, sourceId), eq(emissionSources.organizationId, companyId)))
    await addEvents(tx, { companyId, actorId, sourceId: null }, [
      { action: 'source_deleted', details: { sourceId, source: sourceLabel(source), scope: source.scope } },
    ])
    return { deleted: true as const }
  })
}

/** The company's own sources it doesn't track (max 300), and whether entries use them (then they can't be deleted) */
export async function archivedSources(db: Database, companyId: string) {
  return db
    .select({
      id: emissionSources.id,
      scope: emissionSources.scope,
      category: emissionSources.category,
      name: emissionSources.name,
      unit: sql<string>`coalesce((select min(f.unit) from ${companyFactors} f
        where f.organization_id = ${companyId} and f.source_id = ${emissionSources.id}), '')`,
      used: sql<boolean>`exists (select 1 from ${emissionEntries} e
        where e.source_id = ${emissionSources.id} and e.organization_id = ${companyId})`,
    })
    .from(emissionSources)
    .leftJoin(
      companySources,
      and(eq(companySources.sourceId, emissionSources.id), eq(companySources.organizationId, companyId)),
    )
    .where(and(eq(emissionSources.organizationId, companyId), sql`${companySources.sourceId} is null`))
    .orderBy(asc(emissionSources.scope), asc(emissionSources.category), asc(emissionSources.name))
}

/**
 * The categories and units the company's own sources use (archived ones too),
 * for the suggestions in "Create own source" (manager's feedback 2026-12-09:
 * a new category or unit had to be typed again for the next source). Small:
 * at most 300 own sources.
 */
export async function ownSourceNames(db: Database, companyId: string) {
  const [categories, units] = await Promise.all([
    db
      .selectDistinct({ scope: emissionSources.scope, category: emissionSources.category })
      .from(emissionSources)
      .where(eq(emissionSources.organizationId, companyId))
      .orderBy(asc(emissionSources.scope), asc(emissionSources.category)),
    db
      .selectDistinct({ unit: companyFactors.unit })
      .from(companyFactors)
      .innerJoin(emissionSources, eq(emissionSources.id, companyFactors.sourceId))
      .where(and(eq(companyFactors.organizationId, companyId), eq(emissionSources.organizationId, companyId)))
      .orderBy(asc(companyFactors.unit)),
  ])
  return { categories: categories as { scope: 1 | 2 | 3; category: string }[], units: units.map((row) => row.unit) }
}

/** One source's own values and (for comparison) its built-in factors of every year, newest first */
export async function sourceFactors(db: Database, companyId: string, sourceId: string) {
  const source = await findSource(db, companyId, sourceId)
  if (!source) return null
  const [values, builtIn] = await Promise.all([
    db
      .select({
        id: companyFactors.id,
        unit: companyFactors.unit,
        year: companyFactors.year,
        kgCo2ePerUnit: companyFactors.kgCo2ePerUnit,
        reference: companyFactors.reference,
        notes: companyFactors.notes,
        updatedAt: companyFactors.updatedAt,
        updatedById: users.id,
        updatedByName: users.name,
      })
      .from(companyFactors)
      .leftJoin(users, eq(users.id, companyFactors.updatedBy))
      .where(and(eq(companyFactors.organizationId, companyId), eq(companyFactors.sourceId, sourceId)))
      .orderBy(desc(companyFactors.year), asc(companyFactors.unit)),
    source.own
      ? []
      : db
          .select({
            unit: emissionFactors.unit,
            year: factorSets.year,
            kgCo2ePerUnit: emissionFactors.kgCo2ePerUnit,
            library: factorSets.libraryCode,
          })
          .from(emissionFactors)
          .innerJoin(factorSets, eq(factorSets.id, emissionFactors.factorSetId))
          .where(eq(emissionFactors.sourceId, sourceId))
          .orderBy(desc(factorSets.year), asc(emissionFactors.unit)),
  ])
  return {
    source,
    // An own source has one unit; a built-in source keeps its units (in display order in the app)
    units: [...new Set((source.own ? values : builtIn).map((row) => row.unit))],
    values: values.map(({ updatedById, updatedByName, updatedAt, ...value }) => ({
      ...value,
      updatedAt: updatedAt.toISOString(),
      updatedBy: updatedById ? { id: updatedById, name: updatedByName ?? '' } : null,
    })),
    builtIn: builtIn.map(({ library, ...value }) => ({
      ...value,
      origin: (isFactorOrigin(library) ? library : 'uk-ghg') as FactorOrigin,
    })),
  }
}

/** Oldest year first (history reads in that order) */
const byYear = (values: OwnValue[]) => [...values].sort((a, b) => a.year - b.year)

/**
 * Adds own values for a unit (one or several years), or replaces the ones that
 * are there for the same years. All or nothing, in one transaction.
 */
export async function setOwnValues(
  db: Database,
  { companyId, actorId, sourceId, unit, values }: { companyId: string; actorId: string; sourceId: string; unit: string; values: OwnValue[] },
): Promise<{ changed: boolean; saved: number } | Refusal> {
  return db.transaction(async (tx) => {
    await lockCompanyFactors(tx, companyId)
    const source = await findSource(tx, companyId, sourceId)
    if (!source) return unknownSource
    if (!source.tracked) return notTracked

    const existing = await tx
      .select({
        id: companyFactors.id,
        unit: companyFactors.unit,
        year: companyFactors.year,
        kgCo2ePerUnit: companyFactors.kgCo2ePerUnit,
        reference: companyFactors.reference,
        notes: companyFactors.notes,
      })
      .from(companyFactors)
      .where(and(eq(companyFactors.organizationId, companyId), eq(companyFactors.sourceId, sourceId)))
    const units = source.own
      ? existing.map((row) => row.unit)
      : (
          await tx
            .selectDistinct({ unit: emissionFactors.unit })
            .from(emissionFactors)
            .where(eq(emissionFactors.sourceId, sourceId))
        ).map((row) => row.unit)
    if (!units.includes(unit)) {
      return refuse(
        400,
        'unit_not_available',
        `This source can't be measured in "${unit}". Use one of: ${[...new Set(units)].join(', ')}.`,
      )
    }

    const added: OwnValue[] = []
    const changed: { id: string; from: Omit<OwnValue, 'year'>; value: OwnValue }[] = []
    for (const value of values) {
      const current = existing.find((row) => row.unit === unit && row.year === value.year)
      if (!current) {
        added.push(value)
        continue
      }
      const from = { kgCo2ePerUnit: current.kgCo2ePerUnit, reference: current.reference, notes: current.notes }
      // Saving without a change isn't a change
      const same = from.kgCo2ePerUnit === value.kgCo2ePerUnit && from.reference === value.reference && from.notes === value.notes
      if (!same) changed.push({ id: current.id, from, value })
    }
    if (existing.length + added.length > OWN_FACTOR_LIMITS.valuesPerSource) {
      return refuse(
        400,
        'too_many_values',
        `A source can have up to ${OWN_FACTOR_LIMITS.valuesPerSource} factors of your own. Remove some first.`,
      )
    }

    if (added.length > 0) {
      await tx
        .insert(companyFactors)
        .values(added.map((value) => ({ organizationId: companyId, sourceId, unit, ...value, updatedBy: actorId })))
    }
    // At most a few dozen (OWN_FACTOR_LIMITS.yearsAtOnce), each its own row
    for (const { id, value } of changed) {
      await tx
        .update(companyFactors)
        .set({ kgCo2ePerUnit: value.kgCo2ePerUnit, reference: value.reference, notes: value.notes, updatedBy: actorId, updatedAt: new Date() })
        .where(eq(companyFactors.id, id))
    }
    const events = [
      ...added.map(({ year, ...to }) => ({ year, action: 'factor_added', details: { unit, year, to } as EventDetails })),
      ...changed.map(({ from, value: { year, ...to } }) => ({
        year,
        action: 'factor_changed',
        details: { unit, year, from, to } as EventDetails,
      })),
    ].sort((a, b) => a.year - b.year)
    if (events.length > 0) {
      await addEvents(tx, { companyId, actorId, sourceId }, events.map(({ action, details }) => ({ action, details })))
    }
    return { changed: events.length > 0, saved: events.length }
  })
}

export async function removeOwnValue(
  db: Database,
  { companyId, actorId, sourceId, factorId }: { companyId: string; actorId: string; sourceId: string; factorId: string },
): Promise<{ removed: true } | Refusal> {
  return db.transaction(async (tx) => {
    await lockCompanyFactors(tx, companyId)
    const source = await findSource(tx, companyId, sourceId)
    if (!source) return unknownSource
    if (!source.tracked) return notTracked
    const values = await tx
      .select()
      .from(companyFactors)
      .where(and(eq(companyFactors.organizationId, companyId), eq(companyFactors.sourceId, sourceId)))
    const value = values.find((row) => row.id === factorId)
    if (!value) return refuse(404, 'not_found', 'This factor does not exist.')
    if (source.own && values.length === 1) {
      return refuse(409, 'last_value', 'Your own source needs at least one factor. Change this one, or archive the source.')
    }
    await tx.delete(companyFactors).where(eq(companyFactors.id, factorId))
    const from = { kgCo2ePerUnit: value.kgCo2ePerUnit, reference: value.reference, notes: value.notes }
    await addEvents(tx, { companyId, actorId, sourceId }, [
      { action: 'factor_removed', details: { unit: value.unit, year: value.year, from } },
    ])
    return { removed: true as const }
  })
}

/*
  History of one source, newest first. Keyset cursor: "<created_at>_<id>", with
  the time as Postgres prints it (microseconds; a JS Date would lose them).
*/
const CURSOR = /^(\d{4}-\d{2}-\d{2} [\d:.]+\+\d{2})_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/

/** null: no such source for this company; 'bad-cursor': the cursor isn't one of ours */
export async function factorHistory(db: Database, companyId: string, sourceId: string, cursor?: string) {
  const decoded = cursor ? Buffer.from(cursor, 'base64url').toString('utf8').match(CURSOR) : null
  if (cursor && !decoded) return 'bad-cursor' as const
  if (!(await findSource(db, companyId, sourceId))) return null

  const at = sql<string>`(${companyFactorEvents.createdAt} at time zone 'UTC')::text || '+00'`
  const rows = await db
    .select({
      id: companyFactorEvents.id,
      action: companyFactorEvents.action,
      details: companyFactorEvents.details,
      createdAt: companyFactorEvents.createdAt,
      at,
      actorId: users.id,
      actorName: users.name,
    })
    .from(companyFactorEvents)
    .leftJoin(users, eq(users.id, companyFactorEvents.actorId))
    .where(
      and(
        eq(companyFactorEvents.organizationId, companyId),
        eq(companyFactorEvents.sourceId, sourceId),
        decoded
          ? sql`(${companyFactorEvents.createdAt}, ${companyFactorEvents.id}) < (${decoded[1]}::timestamptz, ${decoded[2]}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(companyFactorEvents.createdAt), desc(companyFactorEvents.id))
    .limit(HISTORY_PAGE + 1)
  const page = rows.slice(0, HISTORY_PAGE)
  const last = page.at(-1)
  return {
    items: page.map((row) => ({
      id: row.id,
      action: row.action,
      details: row.details,
      createdAt: row.createdAt.toISOString(),
      actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '' } : null,
    })),
    nextCursor:
      rows.length > HISTORY_PAGE && last ? Buffer.from(`${last.at}_${last.id}`).toString('base64url') : null,
  }
}
