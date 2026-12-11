import { and, asc, desc, eq, inArray, sql, type Database } from '@hub/db'
import {
  companySources,
  emissionSources,
  members,
  reductionInitiativeAssignees,
  reductionInitiativeEvents,
  reductionInitiativeSources,
  reductionInitiatives,
  reductionTargets,
  users,
} from '@hub/db/schema'
import {
  INITIATIVE_STATUSES,
  countsToward,
  type InitiativeInput,
  type InitiativeStatus,
} from '@hub/shared/initiatives'
import type { TargetScope } from '@hub/shared/targets'
import type { Transaction } from '../reports/report-history'

/*
  A company's reduction initiatives in the database. Every query is limited to
  one company; assignees are only shown (and only allowed anything) while they
  are still members of it.
*/

type Db = Database | Transaction
export type Row = typeof reductionInitiatives.$inferSelect
export type Person = { id: string; name: string } | null
export type Assignee = { id: string; name: string; image: string | null }
export type InitiativeAction = 'created' | 'updated' | 'progress' | 'deleted'

export const PAGE_SIZE = 30
const HISTORY_PAGE = 20
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** One change at a time per company (the limit, and assignee/source checks read and written together) */
export const lockCompanyInitiatives = (tx: Transaction, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`hub:initiatives:${companyId}`}, 0))`)

export async function findInitiative(db: Db, companyId: string, id: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(reductionInitiatives)
    .where(and(eq(reductionInitiatives.organizationId, companyId), eq(reductionInitiatives.id, id)))
  const [row] = lock ? await query.for('update') : await query
  return row ?? null
}

export async function countInitiatives(db: Db, companyId: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(reductionInitiatives)
    .where(eq(reductionInitiatives.organizationId, companyId))
  return row?.count ?? 0
}

export async function recordEvent(
  db: Db,
  event: { companyId: string; initiativeId: string | null; action: InitiativeAction; actorId: string; details: Record<string, unknown> },
) {
  await db.insert(reductionInitiativeEvents).values({
    organizationId: event.companyId,
    initiativeId: event.initiativeId,
    action: event.action,
    actorId: event.actorId,
    details: event.details,
  })
}

/** People in the company (anyone can be assigned, Members too), by name */
export async function companyPeople(db: Db, companyId: string) {
  return db
    .select({ id: users.id, name: users.name, image: users.image, role: members.role })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, companyId))
    .orderBy(asc(users.name), asc(users.id))
}

/** The assignees of these initiatives who are still members of the company */
async function assigneesOf(db: Db, companyId: string, ids: string[]) {
  const result = new Map<string, Assignee[]>()
  if (ids.length === 0) return result
  const rows = await db
    .select({ initiativeId: reductionInitiativeAssignees.initiativeId, id: users.id, name: users.name, image: users.image })
    .from(reductionInitiativeAssignees)
    .innerJoin(users, eq(users.id, reductionInitiativeAssignees.userId))
    .innerJoin(members, and(eq(members.userId, users.id), eq(members.organizationId, companyId)))
    .where(inArray(reductionInitiativeAssignees.initiativeId, ids))
    .orderBy(asc(users.name), asc(users.id))
  for (const { initiativeId, ...person } of rows) {
    const list = result.get(initiativeId) ?? []
    list.push(person)
    result.set(initiativeId, list)
  }
  return result
}

/** Whether this person is assigned to the initiative (requireCompany already checked the membership) */
export async function isAssigned(db: Db, initiativeId: string, userId: string) {
  const [row] = await db
    .select({ userId: reductionInitiativeAssignees.userId })
    .from(reductionInitiativeAssignees)
    .where(and(eq(reductionInitiativeAssignees.initiativeId, initiativeId), eq(reductionInitiativeAssignees.userId, userId)))
  return Boolean(row)
}

/** Sources of the initiative: id, scope, category and name */
async function sourcesOf(db: Db, initiativeId: string) {
  return db
    .select({ id: emissionSources.id, scope: emissionSources.scope, category: emissionSources.category, name: emissionSources.name })
    .from(reductionInitiativeSources)
    .innerJoin(emissionSources, eq(emissionSources.id, reductionInitiativeSources.sourceId))
    .where(eq(reductionInitiativeSources.initiativeId, initiativeId))
    .orderBy(asc(emissionSources.category), asc(emissionSources.name))
}

/**
 * Which of these sources may be linked: the company tracks them (or the
 * initiative already had them, so a source the company stopped tracking
 * doesn't block other changes) and they are of the initiative's scope.
 */
export async function sourceProblem(tx: Transaction, companyId: string, scope: TargetScope, ids: string[], initiativeId?: string) {
  if (ids.length === 0) return { problem: null, sources: [] as { id: string; label: string }[] }
  const rows = await tx
    .select({
      id: emissionSources.id,
      scope: emissionSources.scope,
      category: emissionSources.category,
      name: emissionSources.name,
      tracked: sql<boolean>`${companySources.sourceId} is not null`,
      linked: initiativeId ? sql<boolean>`${reductionInitiativeSources.sourceId} is not null` : sql<boolean>`false`,
    })
    .from(emissionSources)
    .leftJoin(companySources, and(eq(companySources.sourceId, emissionSources.id), eq(companySources.organizationId, companyId)))
    .leftJoin(
      reductionInitiativeSources,
      and(
        eq(reductionInitiativeSources.sourceId, emissionSources.id),
        initiativeId ? eq(reductionInitiativeSources.initiativeId, initiativeId) : sql`false`,
      ),
    )
    .where(inArray(emissionSources.id, ids))
  const usable = rows.filter((row) => row.tracked || row.linked)
  if (usable.length !== ids.length) return { problem: 'Choose sources your company tracks.' }
  if (usable.some((row) => row.scope !== scope)) return { problem: `Choose Scope ${scope} sources, like the initiative.` }
  return { problem: null, sources: usable.map((row) => ({ id: row.id, label: `${row.category} · ${row.name}` })) }
}

/** The assignees as names, or a problem when someone isn't in the company */
export async function assigneeProblem(tx: Transaction, companyId: string, ids: string[]) {
  if (ids.length === 0) return { problem: null, people: [] as { id: string; name: string }[] }
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, companyId), inArray(members.userId, ids)))
  if (rows.length !== ids.length) return { problem: 'Assign people who are in your company.' }
  return { problem: null, people: rows }
}

/** Replace an initiative's sources and assignees */
export async function setLinks(tx: Transaction, initiativeId: string, sourceIds: string[], assigneeIds: string[]) {
  await tx.delete(reductionInitiativeSources).where(eq(reductionInitiativeSources.initiativeId, initiativeId))
  await tx.delete(reductionInitiativeAssignees).where(eq(reductionInitiativeAssignees.initiativeId, initiativeId))
  if (sourceIds.length) await tx.insert(reductionInitiativeSources).values(sourceIds.map((sourceId) => ({ initiativeId, sourceId })))
  if (assigneeIds.length) {
    await tx.insert(reductionInitiativeAssignees).values(assigneeIds.map((userId) => ({ initiativeId, userId })))
  }
}

/** The ids linked now (for the history: who and what was added or removed) */
export async function linksOf(tx: Transaction, companyId: string, initiativeId: string) {
  const [sources, assignees] = await Promise.all([
    sourcesOf(tx, initiativeId),
    tx
      .select({ id: users.id, name: users.name })
      .from(reductionInitiativeAssignees)
      .innerJoin(users, eq(users.id, reductionInitiativeAssignees.userId))
      .innerJoin(members, and(eq(members.userId, users.id), eq(members.organizationId, companyId)))
      .where(eq(reductionInitiativeAssignees.initiativeId, initiativeId)),
  ])
  return {
    sources: sources.map((source) => ({ id: source.id, label: `${source.category} · ${source.name}` })),
    assignees,
  }
}

export const inputOf = (row: Row): Omit<InitiativeInput, 'sourceIds' | 'assigneeIds'> => ({
  title: row.title,
  description: row.description,
  scope: row.scope as TargetScope,
  kgPerYear: row.kgPerYear,
  startYear: row.startYear,
  status: row.status as InitiativeStatus,
  progress: row.progress,
})

/* ---- The list ---- */

export type ListFilter = { status: 'current' | InitiativeStatus; scope?: TargetScope; mine?: string }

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

/** One page of initiatives, newest first; the counts per status come with the first page. Null for an invalid cursor */
export async function listInitiatives(db: Database, companyId: string, filter: ListFilter, cursor?: string) {
  const after = cursor ? decodeCursor(cursor) : null
  if (cursor && !after) return null
  const table = reductionInitiatives
  // Scope and "assigned to me" narrow the counts too; the status is what the counts are about
  const narrowed = and(
    eq(table.organizationId, companyId),
    filter.scope ? eq(table.scope, filter.scope) : undefined,
    filter.mine
      ? sql`exists (select 1 from ${reductionInitiativeAssignees} where ${reductionInitiativeAssignees.initiativeId} = ${table.id} and ${reductionInitiativeAssignees.userId} = ${filter.mine})`
      : undefined,
  )
  const rows = await db
    .select({
      id: table.id,
      title: table.title,
      scope: table.scope,
      kgPerYear: table.kgPerYear,
      startYear: table.startYear,
      status: table.status,
      progress: table.progress,
      updatedAt: table.updatedAt,
      createdAtText: sql<string>`${table.createdAt}::text`,
      sources: sql<number>`(select count(*)::int from ${reductionInitiativeSources} where ${reductionInitiativeSources.initiativeId} = ${table.id})`,
    })
    .from(table)
    .where(
      and(
        narrowed,
        filter.status === 'current' ? sql`${table.status} <> 'cancelled'` : eq(table.status, filter.status),
        after ? sql`(${table.createdAt}, ${table.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(table.createdAt), desc(table.id))
    .limit(PAGE_SIZE + 1)
  const page = rows.slice(0, PAGE_SIZE)
  const last = page.at(-1)

  const [assignees, counts] = await Promise.all([
    assigneesOf(
      db,
      companyId,
      page.map((row) => row.id),
    ),
    after
      ? Promise.resolve(null)
      : db
          .select({ status: table.status, count: sql<number>`count(*)::int` })
          .from(table)
          .where(narrowed)
          .groupBy(table.status),
  ])

  return {
    items: page.map((row) => ({
      id: row.id,
      title: row.title,
      scope: row.scope,
      kgPerYear: row.kgPerYear,
      startYear: row.startYear,
      status: row.status as InitiativeStatus,
      progress: row.progress,
      sources: row.sources,
      updatedAt: row.updatedAt.toISOString(),
      assignees: assignees.get(row.id) ?? [],
    })),
    nextCursor: rows.length > PAGE_SIZE && last ? encodeCursor(last.createdAtText, last.id) : null,
    counts: counts
      ? (Object.fromEntries(INITIATIVE_STATUSES.map((status) => [status, counts.find((row) => row.status === status)?.count ?? 0])) as Record<
          InitiativeStatus,
          number
        >)
      : null,
  }
}

/* ---- One initiative ---- */

/** Everything the detail page shows, or null */
export async function readInitiative(db: Database, companyId: string, id: string) {
  const row = await findInitiative(db, companyId, id)
  if (!row) return null
  const ids = [row.createdBy, row.updatedBy].filter((value): value is string => Boolean(value))
  const [assignees, sources, people, targets] = await Promise.all([
    assigneesOf(db, companyId, [row.id]),
    sourcesOf(db, row.id),
    ids.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : Promise.resolve([]),
    db
      .select({ id: reductionTargets.id, name: reductionTargets.name, scopes: reductionTargets.scopes })
      .from(reductionTargets)
      .where(and(eq(reductionTargets.organizationId, companyId), sql`${reductionTargets.archivedAt} is null`))
      .orderBy(asc(reductionTargets.createdAt), asc(reductionTargets.id)),
  ])
  const names = new Map(people.map((person) => [person.id, person.name]))
  const person = (value: string | null): Person => (value && names.has(value) ? { id: value, name: names.get(value)! } : null)
  const input = inputOf(row)
  return {
    id: row.id,
    ...input,
    revision: row.version,
    assignees: assignees.get(row.id) ?? [],
    sources: sources.map(({ id: sourceId, category, name }) => ({ id: sourceId, category, name })),
    // The current targets it counts toward (none while it's cancelled)
    targets: targets
      .filter((target) => countsToward(input, target.scopes))
      .map((target) => ({ id: target.id, name: target.name })),
    createdAt: row.createdAt.toISOString(),
    createdBy: person(row.createdBy),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: person(row.updatedBy),
  }
}

/** Who did what to one initiative, newest first, 20 per page; null for an invalid cursor */
export async function initiativeHistory(db: Database, companyId: string, id: string, cursor?: string) {
  const after = cursor ? decodeCursor(cursor) : null
  if (cursor && !after) return null
  const events = reductionInitiativeEvents
  const rows = await db
    .select({
      id: events.id,
      action: events.action,
      createdAt: events.createdAt,
      createdAtText: sql<string>`${events.createdAt}::text`,
      details: events.details,
      actorId: users.id,
      actorName: users.name,
    })
    .from(events)
    .leftJoin(users, eq(users.id, events.actorId))
    .where(
      and(
        eq(events.organizationId, companyId),
        eq(events.initiativeId, id),
        after ? sql`(${events.createdAt}, ${events.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(events.createdAt), desc(events.id))
    .limit(HISTORY_PAGE + 1)
  const page = rows.slice(0, HISTORY_PAGE)
  const last = page.at(-1)
  return {
    items: page.map((row) => ({
      id: row.id,
      action: row.action,
      actor: row.actorId ? { id: row.actorId, name: row.actorName ?? '' } : null,
      createdAt: row.createdAt.toISOString(),
      details: row.details,
    })),
    nextCursor: rows.length > HISTORY_PAGE && last ? encodeCursor(last.createdAtText, last.id) : null,
  }
}

/** The initiatives that count toward a target with these scopes (for its plan), largest saving first */
export async function initiativesFor(db: Db, companyId: string, scopes: readonly number[]) {
  const rows = await db
    .select({
      id: reductionInitiatives.id,
      title: reductionInitiatives.title,
      scope: reductionInitiatives.scope,
      kgPerYear: reductionInitiatives.kgPerYear,
      startYear: reductionInitiatives.startYear,
      status: reductionInitiatives.status,
      progress: reductionInitiatives.progress,
    })
    .from(reductionInitiatives)
    .where(
      and(
        eq(reductionInitiatives.organizationId, companyId),
        sql`${reductionInitiatives.status} <> 'cancelled'`,
        inArray(reductionInitiatives.scope, [...scopes]),
      ),
    )
    .orderBy(desc(reductionInitiatives.kgPerYear), asc(reductionInitiatives.title))
  return rows.map((row) => ({ ...row, status: row.status as InitiativeStatus }))
}
