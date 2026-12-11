import { and, asc, desc, eq, inArray, sql, type Database } from '@hub/db'
import { businessMetricValues, businessMetrics, reductionTargetEvents, reductionTargets, users } from '@hub/db/schema'
import { targetPlan, type InitiativeStatus, type TargetPlan } from '@hub/shared/initiatives'
import type { Milestone, TargetInput, TargetKind, TargetPreset, TargetScope } from '@hub/shared/targets'
import { initiativesFor } from '../initiatives/store'
import type { Transaction } from '../reports/report-history'
import { companyFigures, targetProgress, type TargetProgress } from './figures'

/*
  A company's reduction targets and business metrics in the database. Every
  query is limited to one company. Progress is worked out on read (figures.ts),
  for all the targets of a request with the same two grouped queries.
*/

export type Person = { id: string; name: string } | null

export type Metric = {
  id: string
  name: string
  unit: string
  /** Every year with a value, oldest first */
  values: { year: number; value: number }[]
  /** Targets (archived ones too) that use it: it can't be deleted while any do */
  targets: number
}

/**
 * A target's plan: the initiatives that count toward it and, for an absolute
 * target, business as usual, what they save and the gap in the target year
 * (@hub/shared/initiatives targetPlan). Only with one target, not the list.
 */
export type TargetPlanView = {
  initiatives: {
    id: string
    title: string
    scope: number
    kgPerYear: number
    startYear: number
    status: InitiativeStatus
    progress: number
  }[]
  figures: TargetPlan | null
}

export type Target = Omit<TargetInput, 'metricId'> & {
  id: string
  /** Business-as-usual growth in % a year for the plan (null = none entered) */
  growthPercent: number | null
  metric: { id: string; name: string; unit: string } | null
  revision: number
  baseSetAt: string
  baseSetBy: Person
  archivedAt: string | null
  archivedBy: Person
  createdAt: string
  createdBy: Person
  updatedAt: string
  updatedBy: Person
  progress: TargetProgress
  plan?: TargetPlanView
}

type Row = typeof reductionTargets.$inferSelect
export type TargetAction =
  | 'created'
  | 'updated'
  | 'rebased'
  | 'plan'
  | 'archived'
  | 'restored'
  | 'deleted'
  | 'metric_created'
  | 'metric_updated'
  | 'metric_deleted'
  | 'metric_values'

/** One change at a time per company (limits, unique metric names, base figures read and written together) */
export const lockCompanyTargets = (tx: Transaction, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub:targets:${companyId}`}, 0))`)

export function inputOf(row: Row): TargetInput {
  return {
    name: row.name,
    scopes: row.scopes as TargetScope[],
    kind: row.kind as TargetKind,
    metricId: row.metricId,
    baseYear: row.baseYear,
    targetYear: row.targetYear,
    reductionPercent: row.reductionPercent,
    preset: row.preset as TargetPreset,
    milestones: row.milestones as Milestone[],
    notes: row.notes,
  }
}

/** What the history keeps about a target, so it can still name one that was deleted */
export const snapshot = (row: Pick<Row, 'name'>) => ({ name: row.name })

export async function recordEvent(
  tx: Transaction | Database,
  event: { companyId: string; targetId: string | null; action: TargetAction; actorId: string; details: Record<string, unknown> },
) {
  await tx.insert(reductionTargetEvents).values({
    organizationId: event.companyId,
    targetId: event.targetId,
    action: event.action,
    actorId: event.actorId,
    details: event.details,
  })
}

export async function findTarget(db: Database | Transaction, companyId: string, id: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(reductionTargets)
    .where(and(eq(reductionTargets.organizationId, companyId), eq(reductionTargets.id, id)))
  const [row] = lock ? await query.for('update') : await query
  return row ?? null
}

/** Every target of the company: current ones first, then archived, each oldest first (a company keeps at most 30) */
export async function targetRows(db: Database | Transaction, companyId: string) {
  return db
    .select()
    .from(reductionTargets)
    .where(eq(reductionTargets.organizationId, companyId))
    .orderBy(sql`${reductionTargets.archivedAt} is not null`, asc(reductionTargets.createdAt), asc(reductionTargets.id))
}

export async function countTargets(db: Database | Transaction, companyId: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(reductionTargets)
    .where(eq(reductionTargets.organizationId, companyId))
  return row?.count ?? 0
}

/** The company's business metrics with their values and how many targets use each (3 small queries) */
export async function companyMetrics(db: Database | Transaction, companyId: string): Promise<Metric[]> {
  const [metrics, values, uses] = await Promise.all([
    db
      .select({ id: businessMetrics.id, name: businessMetrics.name, unit: businessMetrics.unit })
      .from(businessMetrics)
      .where(eq(businessMetrics.organizationId, companyId))
      .orderBy(asc(businessMetrics.createdAt), asc(businessMetrics.id)),
    db
      .select({ metricId: businessMetricValues.metricId, year: businessMetricValues.year, value: businessMetricValues.value })
      .from(businessMetricValues)
      .where(eq(businessMetricValues.organizationId, companyId))
      .orderBy(asc(businessMetricValues.year)),
    db
      .select({ metricId: reductionTargets.metricId, count: sql<number>`count(*)::int` })
      .from(reductionTargets)
      .where(and(eq(reductionTargets.organizationId, companyId), sql`${reductionTargets.metricId} is not null`))
      .groupBy(reductionTargets.metricId),
  ])
  return metrics.map((metric) => ({
    ...metric,
    values: values.filter((value) => value.metricId === metric.id).map(({ year, value }) => ({ year, value })),
    targets: uses.find((use) => use.metricId === metric.id)?.count ?? 0,
  }))
}

export async function findMetric(db: Database | Transaction, companyId: string, id: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(businessMetrics)
    .where(and(eq(businessMetrics.organizationId, companyId), eq(businessMetrics.id, id)))
  const [row] = lock ? await query.for('update') : await query
  return row ?? null
}

/** A metric's value in one year, or null */
export async function metricValue(db: Database | Transaction, companyId: string, metricId: string, year: number) {
  const [row] = await db
    .select({ value: businessMetricValues.value })
    .from(businessMetricValues)
    .where(
      and(
        eq(businessMetricValues.organizationId, companyId),
        eq(businessMetricValues.metricId, metricId),
        eq(businessMetricValues.year, year),
      ),
    )
  return row?.value ?? null
}

/** The targets of these rows with their progress and people's names */
export async function withProgress(
  db: Database | Transaction,
  companyId: string,
  rows: Row[],
  thisYear: number,
  metrics?: Metric[],
  { plan = false }: { plan?: boolean } = {},
): Promise<Target[]> {
  if (rows.length === 0) return []
  const fromYear = Math.min(...rows.map((row) => row.baseYear))
  const ids = new Set<string>()
  for (const row of rows) for (const id of [row.createdBy, row.updatedBy, row.archivedBy, row.baseSetBy]) if (id) ids.add(id)
  const [figures, allMetrics, people] = await Promise.all([
    companyFigures(db, companyId, fromYear, thisYear),
    metrics ?? (rows.some((row) => row.metricId) ? companyMetrics(db, companyId) : Promise.resolve([] as Metric[])),
    ids.size ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...ids])) : Promise.resolve([]),
  ])
  const names = new Map(people.map((user) => [user.id, user.name]))
  const person = (id: string | null): Person => (id && names.has(id) ? { id, name: names.get(id)! } : null)
  const plans = plan
    ? await Promise.all(rows.map((row) => initiativesFor(db, companyId, row.scopes)))
    : null

  return rows.map((row, index) => {
    const input = inputOf(row)
    const metric = row.metricId ? allMetrics.find((item) => item.id === row.metricId) : undefined
    const values = new Map(metric?.values.map((value) => [value.year, value.value]) ?? [])
    return {
      id: row.id,
      name: input.name,
      scopes: input.scopes,
      kind: input.kind,
      baseYear: input.baseYear,
      targetYear: input.targetYear,
      reductionPercent: input.reductionPercent,
      preset: input.preset,
      milestones: input.milestones,
      notes: input.notes,
      metric: metric ? { id: metric.id, name: metric.name, unit: metric.unit } : null,
      growthPercent: row.bauGrowthPercent,
      revision: row.version,
      baseSetAt: row.baseSetAt.toISOString(),
      baseSetBy: person(row.baseSetBy),
      archivedAt: row.archivedAt?.toISOString() ?? null,
      archivedBy: person(row.archivedBy),
      createdAt: row.createdAt.toISOString(),
      createdBy: person(row.createdBy),
      updatedAt: row.updatedAt.toISOString(),
      updatedBy: person(row.updatedBy),
      progress: targetProgress(
        { ...input, baseKg: row.baseKg, baseMetricValue: row.baseMetricValue },
        figures,
        values,
        thisYear,
      ),
      ...(plans
        ? {
            plan: {
              initiatives: plans[index]!,
              // Business as usual and the gap only mean something in tonnes
              figures:
                row.kind === 'absolute'
                  ? targetPlan(
                      { baseKg: row.baseKg, baseYear: row.baseYear, targetYear: row.targetYear, reductionPercent: row.reductionPercent },
                      row.bauGrowthPercent,
                      plans[index]!,
                    )
                  : null,
            },
          }
        : {}),
    }
  })
}

export async function readTarget(db: Database, companyId: string, id: string, thisYear: number) {
  const row = await findTarget(db, companyId, id)
  return row ? ((await withProgress(db, companyId, [row], thisYear, undefined, { plan: true }))[0] ?? null) : null
}

const HISTORY_PAGE = 20
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const encodeCursor = (createdAt: string, id: string) => Buffer.from(JSON.stringify([createdAt, id])).toString('base64url')
function decodeCursor(cursor: string): [string, string] | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && value[0].length < 60 && UUID.test(String(value[1]))) {
      return value as [string, string]
    }
  } catch {
    // invalid: below
  }
  return null
}

/** Who did what, newest first, 20 per page (one target's, or the company's); null for an invalid cursor */
export async function targetHistory(db: Database, companyId: string, { targetId, cursor }: { targetId?: string; cursor?: string }) {
  const after = cursor ? decodeCursor(cursor) : null
  if (cursor && !after) return null
  const rows = await db
    .select({
      id: reductionTargetEvents.id,
      action: reductionTargetEvents.action,
      createdAt: reductionTargetEvents.createdAt,
      createdAtText: sql<string>`${reductionTargetEvents.createdAt}::text`,
      targetId: reductionTargetEvents.targetId,
      details: reductionTargetEvents.details,
      actorId: users.id,
      actorName: users.name,
    })
    .from(reductionTargetEvents)
    .leftJoin(users, eq(users.id, reductionTargetEvents.actorId))
    .where(
      and(
        eq(reductionTargetEvents.organizationId, companyId),
        targetId ? eq(reductionTargetEvents.targetId, targetId) : undefined,
        after
          ? sql`(${reductionTargetEvents.createdAt}, ${reductionTargetEvents.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(reductionTargetEvents.createdAt), desc(reductionTargetEvents.id))
    .limit(HISTORY_PAGE + 1)
  const page = rows.slice(0, HISTORY_PAGE)
  const last = page.at(-1)
  return {
    items: page.map((row) => ({
      id: row.id,
      action: row.action,
      actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '' } : null,
      createdAt: row.createdAt.toISOString(),
      targetId: row.targetId,
      details: row.details,
    })),
    nextCursor: rows.length > HISTORY_PAGE && last ? encodeCursor(last.createdAtText, last.id) : null,
  }
}
