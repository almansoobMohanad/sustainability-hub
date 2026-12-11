import { createRoute, z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { eq, sql, type Database } from '@hub/db'
import { reductionInitiatives } from '@hub/db/schema'
import {
  ASSIGNEE_STATUSES,
  INITIATIVE_LIMITS,
  INITIATIVE_STATUSES,
  initiativeProblem,
  type InitiativeInput,
} from '@hub/shared/initiatives'
import { can } from '@hub/shared/permissions'
import type { TargetScope } from '@hub/shared/targets'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import {
  assigneeProblem,
  companyPeople,
  countInitiatives,
  findInitiative,
  initiativeHistory,
  inputOf,
  isAssigned,
  linksOf,
  listInitiatives,
  lockCompanyInitiatives,
  readInitiative,
  recordEvent,
  setLinks,
  sourceProblem,
} from '../initiatives/store'
import { createRouter, errorResponse, forbidden } from './common'
import { PersonSchema, invalid } from './report-common'

/*
  Reduction initiatives. Everyone in the company sees them; Admins and Managers
  add, change, assign and cancel them (initiatives:update); the people an
  initiative is assigned to update its progress, whatever their role; only
  Admins delete one for good, once it's cancelled (initiatives:delete).

    GET    /api/v1/initiatives                 one page (?status=current|planned|...&scope&mine=true&cursor)
    GET    /api/v1/initiatives/people          who can be assigned (everyone in the company)
    POST   /api/v1/initiatives                 add one
    GET    /api/v1/initiatives/{id}
    PATCH  /api/v1/initiatives/{id}            change it (sends `revision`)
    POST   /api/v1/initiatives/{id}/progress   status, progress and a note (assignees too)
    DELETE /api/v1/initiatives/{id}            a cancelled one (Admin)
    GET    /api/v1/initiatives/{id}/history

  Targets read them for their plan (targets/store.ts).
*/

const BASE = '/v1/initiatives'

const AssigneeSchema = z.object({ id: z.string(), name: z.string(), image: z.string().nullable() })

const ListItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  scope: z.number().int(),
  kgPerYear: z.number(),
  startYear: z.number().int(),
  status: z.enum(INITIATIVE_STATUSES),
  progress: z.number().int(),
  sources: z.number().int(),
  assignees: z.array(AssigneeSchema),
  updatedAt: z.string(),
})

const InitiativeSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    scope: z.number().int(),
    kgPerYear: z.number(),
    startYear: z.number().int(),
    status: z.enum(INITIATIVE_STATUSES),
    progress: z.number().int(),
    revision: z.number().int(),
    assignees: z.array(AssigneeSchema),
    sources: z.array(z.object({ id: z.string(), category: z.string(), name: z.string() })),
    targets: z.array(z.object({ id: z.string(), name: z.string() })),
    createdAt: z.string(),
    createdBy: PersonSchema,
    updatedAt: z.string(),
    updatedBy: PersonSchema,
  })
  .openapi('ReductionInitiative')

const InputSchema = z.object({
  title: z.string().max(1_000),
  description: z.string().max(10_000).nullable(),
  scope: z.number().int(),
  kgPerYear: z.number(),
  startYear: z.number().int(),
  status: z.enum(INITIATIVE_STATUSES),
  progress: z.number().int(),
  sourceIds: z.array(z.uuid()).max(50),
  assigneeIds: z.array(z.uuid()).max(50),
})

const idParam = z.object({ id: z.uuid().openapi({ param: { name: 'id', in: 'path' } }) })
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
})
const body = <T extends z.ZodType>(schema: T) => ({ body: { content: { 'application/json': { schema } } } })
const common = {
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed, or no active company'),
}
const one = json(InitiativeSchema, 'The initiative')

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Initiatives'],
  summary: "One page of the company's reduction initiatives, newest first",
  request: {
    query: z.object({
      status: z.enum(['current', ...INITIATIVE_STATUSES]).optional().openapi({ description: 'current (default) = all but cancelled' }),
      scope: z.enum(['1', '2', '3']).optional(),
      mine: z.enum(['true']).optional().openapi({ description: 'Only the ones assigned to me' }),
      cursor: z.string().max(200).optional(),
    }),
  },
  responses: {
    200: json(
      z.object({
        items: z.array(ListItemSchema),
        nextCursor: z.string().nullable(),
        /** Per status with the same scope and "mine" filters; first page only */
        counts: z.record(z.enum(INITIATIVE_STATUSES), z.number().int()).nullable(),
      }),
      'One page',
    ),
    400: errorResponse('Invalid cursor'),
    ...common,
  },
})

const peopleRoute = createRoute({
  method: 'get',
  path: `${BASE}/people`,
  tags: ['Initiatives'],
  summary: 'Everyone in the company, who can be assigned to initiatives',
  responses: { 200: json(z.object({ people: z.array(AssigneeSchema) }), 'By name'), ...common },
})

const createInitiativeRoute = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Initiatives'],
  summary: 'Add a reduction initiative (Admin, Manager)',
  request: body(InputSchema),
  responses: {
    201: one,
    400: errorResponse('Invalid initiative'),
    404: errorResponse('Deleted meanwhile'),
    409: errorResponse('Too many'),
    ...common,
  },
})

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{id}`,
  tags: ['Initiatives'],
  summary: 'One initiative',
  request: { params: idParam },
  responses: { 200: one, 404: errorResponse('Not found'), ...common },
})

const patchRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{id}`,
  tags: ['Initiatives'],
  summary: 'Change an initiative (Admin, Manager)',
  request: { params: idParam, ...body(InputSchema.extend({ revision: z.number().int() })) },
  responses: {
    200: one,
    400: errorResponse('Invalid initiative'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile (initiative_changed)'),
    ...common,
  },
})

const progressRoute = createRoute({
  method: 'post',
  path: `${BASE}/{id}/progress`,
  tags: ['Initiatives'],
  summary: 'Update the status and progress, with a note (Admin, Manager, or someone it is assigned to)',
  request: {
    params: idParam,
    ...body(
      z.object({
        revision: z.number().int(),
        status: z.enum(INITIATIVE_STATUSES),
        progress: z.number().int(),
        note: z.string().max(5_000).nullable().optional(),
      }),
    ),
  },
  responses: {
    200: one,
    400: errorResponse('Invalid progress'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile (initiative_changed)'),
    ...common,
  },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{id}`,
  tags: ['Initiatives'],
  summary: 'Delete a cancelled initiative for good (Admin)',
  request: { params: idParam },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Deleted'),
    404: errorResponse('Not found'),
    409: errorResponse('Not cancelled'),
    ...common,
  },
})

const historyRoute = createRoute({
  method: 'get',
  path: `${BASE}/{id}/history`,
  tags: ['Initiatives'],
  summary: 'Who changed what and the progress updates, newest first',
  request: { params: idParam, query: z.object({ cursor: z.string().max(200).optional() }) },
  responses: {
    200: json(
      z.object({
        items: z.array(
          z.object({
            id: z.string(),
            action: z.string(),
            actor: PersonSchema,
            createdAt: z.string(),
            details: z.record(z.string(), z.unknown()),
          }),
        ),
        nextCursor: z.string().nullable(),
      }),
      'One page',
    ),
    400: errorResponse('Invalid cursor'),
    404: errorResponse('Not found'),
    ...common,
  },
})

const notFound = { error: { code: 'not_found', message: 'This initiative no longer exists.' } }
const changedError = {
  error: { code: 'initiative_changed', message: 'Someone changed this initiative meanwhile. Check their changes and try again.' },
}

/** The initiative as sent, tidied (trimmed text) and checked with the rules the form shows */
function parseInput(raw: z.infer<typeof InputSchema>) {
  const input: InitiativeInput = {
    ...raw,
    title: raw.title.trim(),
    description: raw.description?.trim() || null,
    scope: raw.scope as TargetScope,
  }
  const problem = initiativeProblem(input)
  return problem ? { problem: problem.message } : { input }
}

type Snapshot = ReturnType<typeof inputOf>
const FIELDS = ['title', 'description', 'scope', 'kgPerYear', 'startYear', 'status', 'progress'] as const

/** What changed, for the history (a description's text isn't copied: only that it changed) */
function changes(before: Snapshot, after: Snapshot) {
  const changed = FIELDS.filter((key) => before[key] !== after[key])
  const values = (from: Snapshot) => Object.fromEntries(changed.filter((key) => key !== 'description').map((key) => [key, from[key]]))
  return { changed, before: values(before), after: values(after) }
}

/** Added and removed, by name */
function linkChanges<T extends { id: string }>(before: T[], after: T[], name: (item: T) => string) {
  const was = new Set(before.map((item) => item.id))
  const now = new Set(after.map((item) => item.id))
  const added = after.filter((item) => !was.has(item.id)).map(name)
  const removed = before.filter((item) => !now.has(item.id)).map(name)
  return added.length || removed.length ? { added, removed } : null
}

export function initiativeRoutes({ db, auth }: { db: Database; auth: Auth }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  for (const path of [BASE, `${BASE}/*`]) app.use(path, requireSession(auth), requireCompany(db))

  type C = Context<{ Variables: CompanyVariables }>
  const allowed = (c: C, action: 'update' | 'delete') => can(c.var.company.role, 'initiatives', action)

  async function respond<S extends 200 | 201>(c: C, id: string, status: S) {
    const initiative = await readInitiative(db, c.var.company.id, id)
    return initiative ? c.json(initiative, status) : c.json(notFound, 404)
  }

  app.openapi(listRoute, async (c) => {
    const query = c.req.valid('query')
    const page = await listInitiatives(
      db,
      c.var.company.id,
      {
        status: query.status ?? 'current',
        scope: query.scope ? (Number(query.scope) as TargetScope) : undefined,
        mine: query.mine ? c.var.user.id : undefined,
      },
      query.cursor,
    )
    return page ? c.json(page, 200) : c.json(invalid('Invalid cursor.'), 400)
  })

  app.openapi(peopleRoute, async (c) => {
    const people = await companyPeople(db, c.var.company.id)
    return c.json({ people: people.map(({ id, name, image }) => ({ id, name, image })) }, 200)
  })

  app.openapi(createInitiativeRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const parsed = parseInput(c.req.valid('json'))
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const { input } = parsed
    const companyId = c.var.company.id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyInitiatives(tx, companyId)
      if ((await countInitiatives(tx, companyId)) >= INITIATIVE_LIMITS.perCompany) return { status: 'too_many' as const }
      const sources = await sourceProblem(tx, companyId, input.scope, input.sourceIds)
      if (sources.problem) return { status: 'invalid' as const, message: sources.problem }
      const people = await assigneeProblem(tx, companyId, input.assigneeIds)
      if (people.problem) return { status: 'invalid' as const, message: people.problem }
      const { sourceIds, assigneeIds, ...fields } = input
      const [created] = await tx
        .insert(reductionInitiatives)
        .values({ organizationId: companyId, ...fields, createdBy: userId, updatedBy: userId })
        .returning({ id: reductionInitiatives.id })
      await setLinks(tx, created!.id, sourceIds, assigneeIds)
      await recordEvent(tx, {
        companyId,
        initiativeId: created!.id,
        action: 'created',
        actorId: userId,
        details: {
          title: fields.title,
          scope: fields.scope,
          kgPerYear: fields.kgPerYear,
          startYear: fields.startYear,
          status: fields.status,
          progress: fields.progress,
          assignees: people.people!.map((person) => person.name),
          sources: sources.sources!.map((source) => source.label),
        },
      })
      return { status: 'created' as const, id: created!.id }
    })

    if (result.status === 'too_many') {
      return c.json(
        {
          error: {
            code: 'too_many',
            message: `A company can keep ${INITIATIVE_LIMITS.perCompany} initiatives. Delete cancelled ones first.`,
          },
        },
        409,
      )
    }
    if (result.status === 'invalid') return c.json(invalid(result.message), 400)
    return respond(c, result.id, 201)
  })

  app.openapi(getRoute, async (c) => respond(c, c.req.valid('param').id, 200))

  app.openapi(patchRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const { revision, ...raw } = c.req.valid('json')
    const parsed = parseInput(raw)
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const { input } = parsed
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyInitiatives(tx, companyId)
      const current = await findInitiative(tx, companyId, id, { lock: true })
      if (!current) return { status: 404 as const }
      if (current.version !== revision) return { status: 'changed' as const }
      const sources = await sourceProblem(tx, companyId, input.scope, input.sourceIds, id)
      if (sources.problem) return { status: 'invalid' as const, message: sources.problem }
      const people = await assigneeProblem(tx, companyId, input.assigneeIds)
      if (people.problem) return { status: 'invalid' as const, message: people.problem }

      const { sourceIds, assigneeIds, ...fields } = input
      const diff = changes(inputOf(current), fields)
      const links = await linksOf(tx, companyId, id)
      const sourceDiff = linkChanges(links.sources, sources.sources!, (source) => source.label)
      const assigneeDiff = linkChanges(links.assignees, people.people!, (person) => person.name)
      if (diff.changed.length === 0 && !sourceDiff && !assigneeDiff) return { status: 'same' as const }

      await tx
        .update(reductionInitiatives)
        .set({ ...fields, version: current.version + 1, updatedAt: sql`now()`, updatedBy: userId })
        .where(eq(reductionInitiatives.id, id))
      await setLinks(tx, id, sourceIds, assigneeIds)
      await recordEvent(tx, {
        companyId,
        initiativeId: id,
        action: 'updated',
        actorId: userId,
        details: {
          title: fields.title,
          ...diff,
          ...(sourceDiff ? { sources: sourceDiff } : {}),
          ...(assigneeDiff ? { assignees: assigneeDiff } : {}),
        },
      })
      return { status: 'saved' as const }
    })

    if (result.status === 404) return c.json(notFound, 404)
    if (result.status === 'changed') return c.json(changedError, 409)
    if (result.status === 'invalid') return c.json(invalid(result.message), 400)
    return respond(c, id, 200)
  })

  app.openapi(progressRoute, async (c) => {
    const { revision, status, progress, note: rawNote } = c.req.valid('json')
    const note = rawNote?.trim() || null
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) {
      return c.json(invalid('Progress is a whole number from 0 to 100%.'), 400)
    }
    if (note && note.length > INITIATIVE_LIMITS.note) {
      return c.json(invalid(`Keep the note under ${INITIATIVE_LIMITS.note} characters.`), 400)
    }
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const manages = allowed(c, 'update')

    const result = await db.transaction(async (tx) => {
      const current = await findInitiative(tx, companyId, id, { lock: true })
      if (!current) return { status: 404 as const }
      // Someone who neither manages initiatives nor is assigned to this one can't tell it exists apart from reading it
      if (!manages && !(await isAssigned(tx, id, userId))) return { status: 'forbidden' as const }
      if (!manages && (current.status === 'cancelled' || !ASSIGNEE_STATUSES.includes(status))) {
        return { status: 'not_yours' as const }
      }
      if (current.version !== revision) return { status: 'changed' as const }
      const statusChanged = current.status !== status
      const progressChanged = current.progress !== progress
      if (!statusChanged && !progressChanged && !note) return { status: 'same' as const }

      if (statusChanged || progressChanged) {
        await tx
          .update(reductionInitiatives)
          .set({ status, progress, version: current.version + 1, updatedAt: sql`now()`, updatedBy: userId })
          .where(eq(reductionInitiatives.id, id))
      }
      await recordEvent(tx, {
        companyId,
        initiativeId: id,
        action: 'progress',
        actorId: userId,
        details: {
          title: current.title,
          ...(statusChanged ? { status: { before: current.status, after: status } } : {}),
          ...(progressChanged ? { progress: { before: current.progress, after: progress } } : {}),
          note,
        },
      })
      return { status: 'saved' as const }
    })

    if (result.status === 404) return c.json(notFound, 404)
    if (result.status === 'forbidden') return c.json(forbidden, 403)
    if (result.status === 'not_yours') {
      return c.json(
        { error: { code: 'forbidden', message: 'Only Admins and Managers cancel an initiative or take it up again.' } },
        403,
      )
    }
    if (result.status === 'changed') return c.json(changedError, 409)
    return respond(c, id, 200)
  })

  app.openapi(deleteRoute, async (c) => {
    if (!allowed(c, 'delete')) return c.json(forbidden, 403)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const result = await db.transaction(async (tx) => {
      const current = await findInitiative(tx, companyId, id, { lock: true })
      if (!current) return 404 as const
      if (current.status !== 'cancelled') return 'not_cancelled' as const
      await tx.delete(reductionInitiatives).where(eq(reductionInitiatives.id, id))
      await recordEvent(tx, { companyId, initiativeId: null, action: 'deleted', actorId: userId, details: { title: current.title } })
      return 'deleted' as const
    })
    if (result === 404) return c.json(notFound, 404)
    if (result === 'not_cancelled') {
      return c.json({ error: { code: 'not_cancelled', message: 'Cancel the initiative before deleting it.' } }, 409)
    }
    return c.json({ deleted: true as const }, 200)
  })

  app.openapi(historyRoute, async (c) => {
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    if (!(await findInitiative(db, companyId, id))) return c.json(notFound, 404)
    const page = await initiativeHistory(db, companyId, id, c.req.valid('query').cursor)
    return page ? c.json(page, 200) : c.json(invalid('Invalid cursor.'), 400)
  })

  return app
}
