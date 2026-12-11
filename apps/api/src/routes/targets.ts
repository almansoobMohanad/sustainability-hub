import { createRoute, z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { and, eq, inArray, sql, type Database } from '@hub/db'
import { businessMetricValues, businessMetrics, reductionTargets } from '@hub/db/schema'
import { INITIATIVE_STATUSES, growthProblem } from '@hub/shared/initiatives'
import { can } from '@hub/shared/permissions'
import {
  METRIC_LIMITS,
  TARGET_KINDS,
  TARGET_LIMITS,
  TARGET_PRESETS,
  TARGET_STATUSES,
  metricProblem,
  metricValueProblem,
  normaliseScopes,
  presetMatches,
  scopesLabel,
  sortedMilestones,
  targetProblem,
  type TargetInput,
  type TargetScope,
} from '@hub/shared/targets'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import type { Transaction } from '../reports/report-history'
import { baseYearOptions, companyFigures, verifiedYear } from '../targets/figures'
import {
  companyMetrics,
  countTargets,
  findMetric,
  findTarget,
  inputOf,
  lockCompanyTargets,
  metricValue,
  readTarget,
  recordEvent,
  snapshot,
  targetHistory,
  targetRows,
  withProgress,
} from '../targets/store'
import { createRouter, currentYear, errorResponse, forbidden } from './common'
import { PersonSchema, invalid } from './report-common'

/*
  Reduction targets and the business metrics of intensity targets. Everyone in
  the company sees them; Admins and Managers set, change, archive and restore
  targets and keep the metrics (targets:update); only Admins delete a target
  for good (targets:delete).

    GET    /api/v1/targets                     every target with its progress, and the metrics
    GET    /api/v1/targets/base-years          years that can be a base year for these scopes
    GET    /api/v1/targets/history             who did what (?targetId= for one target)
    POST   /api/v1/targets                     set a target (its base year's figures are copied)
    GET    /api/v1/targets/{id}
    PATCH  /api/v1/targets/{id}                change it (sends `revision`; a reason goes to the history)
    POST   /api/v1/targets/{id}/rebase         copy the base year's figures again, with a reason
    PUT    /api/v1/targets/{id}/plan           the plan's business-as-usual growth (% a year, or null)
    POST   /api/v1/targets/{id}/archive | /restore
    DELETE /api/v1/targets/{id}                an archived one (Admin)
    POST   /api/v1/business-metrics            add a metric
    PATCH  /api/v1/business-metrics/{id}       rename it
    DELETE /api/v1/business-metrics/{id}       only when no target uses it
    PUT    /api/v1/business-metrics/{id}/values   set or clear yearly values

  Progress is calculated on every read from VERIFIED entries (targets/figures.ts).
*/

const BASE = '/v1/targets'
const METRICS = '/v1/business-metrics'

const MilestoneSchema = z.object({ year: z.number().int(), reductionPercent: z.number() })

const GapSchema = z.object({
  sourceId: z.string(),
  name: z.string(),
  category: z.string(),
  months: z.number().int(),
  baseMonths: z.number().int(),
})

const YearSchema = z.object({
  year: z.number().int(),
  kg: z.number(),
  entries: z.number().int(),
  pending: z.number().int(),
  metricValue: z.number().nullable(),
  value: z.number().nullable(),
  reductionPercent: z.number().nullable(),
  plannedPercent: z.number(),
  plannedValue: z.number(),
  onTrack: z.boolean().nullable(),
  gaps: z.array(GapSchema),
  moreGaps: z.number().int(),
})

const ProgressSchema = z.object({
  base: z.object({
    kg: z.number(),
    metricValue: z.number().nullable(),
    value: z.number(),
    currentKg: z.number(),
    currentMetricValue: z.number().nullable(),
    entries: z.number().int(),
    pending: z.number().int(),
    changed: z.boolean(),
  }),
  targetValue: z.number(),
  years: z.array(YearSchema),
  latest: z.object({ year: z.number().int(), value: z.number(), reductionPercent: z.number() }).nullable(),
  status: z.enum(TARGET_STATUSES),
  soFar: z
    .object({
      year: z.number().int(),
      months: z.array(z.number().int()),
      kg: z.number(),
      pending: z.number().int(),
      previousKg: z.number().nullable(),
      plannedValue: z.number(),
    })
    .nullable(),
  estimate: z
    .object({
      year: z.number().int(),
      months: z.array(z.number().int()),
      soFarKg: z.number(),
      kg: z.number().nullable(),
      value: z.number().nullable(),
      plannedValue: z.number(),
      reductionPercent: z.number().nullable(),
      onTrack: z.boolean().nullable(),
      problem: z.enum(['not_comparable', 'metric_missing']).nullable(),
    })
    .nullable(),
  trend: z.object({
    used: z.array(z.number().int()),
    leftOut: z.array(z.number().int()),
    line: z
      .object({
        yearlyPercent: z.number(),
        points: z.array(z.object({ year: z.number().int(), value: z.number(), low: z.number(), high: z.number() })),
        atTarget: z.object({ value: z.number(), low: z.number(), high: z.number() }).nullable(),
        outlook: z.enum(['reaches', 'misses', 'unclear']).nullable(),
        reachYear: z.number().int().nullable(),
      })
      .nullable(),
  }),
})

const PlanInitiativeSchema = z.object({ id: z.string(), title: z.string(), kgPerYear: z.number(), startYear: z.number().int() })

/** Only with one target (GET /targets/{id} and changes), not in the list */
const PlanSchema = z.object({
  /** The initiatives that count toward the target (its scopes, not cancelled), largest saving first */
  initiatives: z.array(
    PlanInitiativeSchema.extend({
      scope: z.number().int(),
      status: z.enum(INITIATIVE_STATUSES),
      progress: z.number().int(),
    }),
  ),
  /** Absolute targets only: the target year with business as usual and the initiatives */
  figures: z
    .object({
      year: z.number().int(),
      baseKg: z.number(),
      bauKg: z.number(),
      growthKg: z.number(),
      reductionKg: z.number(),
      planKg: z.number(),
      targetKg: z.number(),
      gapKg: z.number(),
      reaches: z.boolean(),
      counted: z.array(PlanInitiativeSchema),
      later: z.array(PlanInitiativeSchema),
    })
    .nullable(),
})

const TargetSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    scopes: z.array(z.number().int()),
    kind: z.enum(TARGET_KINDS),
    metric: z.object({ id: z.string(), name: z.string(), unit: z.string() }).nullable(),
    growthPercent: z.number().nullable(),
    baseYear: z.number().int(),
    targetYear: z.number().int(),
    reductionPercent: z.number(),
    preset: z.enum(TARGET_PRESETS),
    milestones: z.array(MilestoneSchema),
    notes: z.string().nullable(),
    revision: z.number().int(),
    baseSetAt: z.string(),
    baseSetBy: PersonSchema,
    archivedAt: z.string().nullable(),
    archivedBy: PersonSchema,
    createdAt: z.string(),
    createdBy: PersonSchema,
    updatedAt: z.string(),
    updatedBy: PersonSchema,
    progress: ProgressSchema,
    plan: PlanSchema.optional(),
  })
  .openapi('ReductionTarget')

const MetricSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    unit: z.string(),
    values: z.array(z.object({ year: z.number().int(), value: z.number() })),
    targets: z.number().int(),
  })
  .openapi('BusinessMetric')

const InputSchema = z.object({
  name: z.string().max(1_000),
  scopes: z.array(z.number().int()).max(3),
  kind: z.enum(TARGET_KINDS),
  metricId: z.uuid().nullable(),
  baseYear: z.number().int(),
  targetYear: z.number().int(),
  reductionPercent: z.number(),
  preset: z.enum(TARGET_PRESETS),
  milestones: z.array(MilestoneSchema).max(20),
  notes: z.string().max(10_000).nullable(),
})

const reasonText = z.string().max(TARGET_LIMITS.reason).nullable().optional()
const MetricInputSchema = z.object({ name: z.string().max(1_000), unit: z.string().max(1_000) })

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
const one = json(TargetSchema, 'The target with its progress')

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Targets'],
  summary: "The company's reduction targets with their progress, and its business metrics",
  responses: {
    200: json(z.object({ targets: z.array(TargetSchema), metrics: z.array(MetricSchema), thisYear: z.number().int() }), 'Everything'),
    ...common,
  },
})

const baseYearsRoute = createRoute({
  method: 'get',
  path: `${BASE}/base-years`,
  tags: ['Targets'],
  summary: 'Complete years with verified entries of these scopes (for choosing a base year)',
  request: { query: z.object({ scopes: z.string().max(20).openapi({ example: '1,2' }) }) },
  responses: {
    200: json(
      z.object({
        years: z.array(z.object({ year: z.number().int(), kg: z.number(), entries: z.number().int(), pending: z.number().int() })),
      }),
      'Newest first',
    ),
    400: errorResponse('Invalid scopes'),
    ...common,
  },
})

const historyRoute = createRoute({
  method: 'get',
  path: `${BASE}/history`,
  tags: ['Targets'],
  summary: 'Who set, changed, archived or deleted what, newest first',
  request: { query: z.object({ targetId: z.uuid().optional(), cursor: z.string().max(200).optional() }) },
  responses: {
    200: json(
      z.object({
        items: z.array(
          z.object({
            id: z.string(),
            action: z.string(),
            actor: PersonSchema,
            createdAt: z.string(),
            targetId: z.string().nullable(),
            details: z.record(z.string(), z.unknown()),
          }),
        ),
        nextCursor: z.string().nullable(),
      }),
      'One page',
    ),
    400: errorResponse('Invalid cursor'),
    ...common,
  },
})

const createTargetRoute = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Targets'],
  summary: 'Set a reduction target (Admin, Manager)',
  request: body(InputSchema),
  responses: { 201: one, 400: errorResponse('Invalid target'), 404: errorResponse('Not found'), 409: errorResponse('Too many'), ...common },
})

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{id}`,
  tags: ['Targets'],
  summary: 'One target with its progress',
  request: { params: idParam },
  responses: { 200: one, 404: errorResponse('Not found'), ...common },
})

const patchRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{id}`,
  tags: ['Targets'],
  summary: 'Change a target (Admin, Manager)',
  request: { params: idParam, ...body(InputSchema.extend({ revision: z.number().int(), reason: reasonText })) },
  responses: {
    200: one,
    400: errorResponse('Invalid target'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile (target_changed), or archived'),
    ...common,
  },
})

const rebaseRoute = createRoute({
  method: 'post',
  path: `${BASE}/{id}/rebase`,
  tags: ['Targets'],
  summary: "Copy the base year's current figures into the target, with a reason (Admin, Manager)",
  request: { params: idParam, ...body(z.object({ revision: z.number().int(), reason: z.string().max(TARGET_LIMITS.reason) })) },
  responses: {
    200: one,
    400: errorResponse('No reason, or the base year has no verified data any more'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile, or archived'),
    ...common,
  },
})

const planRoute = createRoute({
  method: 'put',
  path: `${BASE}/{id}/plan`,
  tags: ['Targets'],
  summary: "Set the plan's business-as-usual growth in % a year, or clear it (Admin, Manager)",
  request: { params: idParam, ...body(z.object({ revision: z.number().int(), growthPercent: z.number().nullable() })) },
  responses: {
    200: one,
    400: errorResponse('Invalid growth'),
    404: errorResponse('Not found'),
    409: errorResponse('Changed by someone else meanwhile, or archived'),
    ...common,
  },
})

const stateRoute = (action: 'archive' | 'restore') =>
  createRoute({
    method: 'post',
    path: `${BASE}/{id}/${action}`,
    tags: ['Targets'],
    summary: action === 'archive' ? 'Archive a target (Admin, Manager)' : 'Restore an archived target (Admin, Manager)',
    request: { params: idParam },
    responses: { 200: one, 404: errorResponse('Not found'), ...common },
  })

const deleteRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{id}`,
  tags: ['Targets'],
  summary: 'Delete an archived target for good (Admin)',
  request: { params: idParam },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Deleted'),
    404: errorResponse('Not found'),
    409: errorResponse('Not archived'),
    ...common,
  },
})

const createMetricRoute = createRoute({
  method: 'post',
  path: METRICS,
  tags: ['Targets'],
  summary: 'Add a business metric (Admin, Manager)',
  request: body(MetricInputSchema),
  responses: {
    201: json(MetricSchema, 'The metric'),
    400: errorResponse('Invalid metric'),
    409: errorResponse('Name taken, or too many'),
    ...common,
  },
})

const patchMetricRoute = createRoute({
  method: 'patch',
  path: `${METRICS}/{id}`,
  tags: ['Targets'],
  summary: 'Rename a business metric or change its unit (Admin, Manager)',
  request: { params: idParam, ...body(MetricInputSchema) },
  responses: {
    200: json(MetricSchema, 'The metric'),
    400: errorResponse('Invalid metric'),
    404: errorResponse('Not found'),
    409: errorResponse('Name taken'),
    ...common,
  },
})

const deleteMetricRoute = createRoute({
  method: 'delete',
  path: `${METRICS}/{id}`,
  tags: ['Targets'],
  summary: 'Delete a business metric that no target uses (Admin, Manager)',
  request: { params: idParam },
  responses: {
    200: json(z.object({ deleted: z.literal(true) }), 'Deleted'),
    404: errorResponse('Not found'),
    409: errorResponse('A target uses it'),
    ...common,
  },
})

const metricValuesRoute = createRoute({
  method: 'put',
  path: `${METRICS}/{id}/values`,
  tags: ['Targets'],
  summary: "Set or clear a business metric's yearly values (Admin, Manager)",
  request: {
    params: idParam,
    ...body(
      z.object({
        values: z
          .array(z.object({ year: z.number().int(), value: z.number().nullable() }))
          .min(1)
          .max(METRIC_LIMITS.valuesAtOnce),
      }),
    ),
  },
  responses: {
    200: json(MetricSchema, 'The metric with its values'),
    400: errorResponse('Invalid values'),
    404: errorResponse('Not found'),
    409: errorResponse("The base year value of an intensity target can't be cleared"),
    ...common,
  },
})

const notFound = { error: { code: 'not_found', message: 'This target no longer exists.' } }
const metricNotFound = { error: { code: 'not_found', message: 'This business metric no longer exists.' } }
const archivedError = { error: { code: 'archived', message: 'Restore this target before changing it.' } }
const changedError = {
  error: { code: 'target_changed', message: 'Someone changed this target meanwhile. Check their changes and try again.' },
}

/** The target as sent, tidied (trimmed text, scopes in order) and checked with the rules the form shows */
function parseInput(raw: z.infer<typeof InputSchema>, thisYear: number) {
  const input: TargetInput = {
    ...raw,
    name: raw.name.trim(),
    scopes: raw.scopes as TargetScope[],
    notes: raw.notes?.trim() || null,
    milestones: sortedMilestones(raw.milestones),
  }
  const problem = targetProblem(input, thisYear)
  if (problem) return { problem: problem.message }
  input.scopes = normaliseScopes(input.scopes)
  // A preset's name stays only while the target meets it ("1.5 °C pace" must stay true)
  if (!presetMatches(input)) input.preset = 'custom'
  return { input }
}

/** The base year's figures for a target: verified emissions (and the metric's value), or why it can't be the base */
async function baseFigures(tx: Transaction, companyId: string, input: TargetInput) {
  const { kg, entries } = await verifiedYear(tx, companyId, input.baseYear, input.scopes)
  if (entries === 0 || kg <= 0) {
    return {
      problem: `${input.baseYear} has no verified entries for ${scopesLabel(input.scopes)}. Choose a year with verified data, or verify its entries first.`,
    }
  }
  if (input.kind === 'absolute') return { kg, metricValue: null }
  const metric = await findMetric(tx, companyId, input.metricId!)
  if (!metric) return { problem: 'Choose one of your business metrics.' }
  const value = await metricValue(tx, companyId, metric.id, input.baseYear)
  if (!value) return { problem: `Enter ${metric.name} for ${input.baseYear} first, under Business metrics.` }
  return { kg, metricValue: value }
}

const BASE_FIELDS = ['scopes', 'kind', 'metricId', 'baseYear'] as const

/** Which fields differ, with their values before and after (for the history) */
function changes(before: TargetInput, after: TargetInput) {
  const changed = (Object.keys(after) as (keyof TargetInput)[]).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  )
  return {
    changed,
    before: Object.fromEntries(changed.map((key) => [key, before[key]])),
    after: Object.fromEntries(changed.map((key) => [key, after[key]])),
  }
}

export function targetRoutes({ db, auth }: { db: Database; auth: Auth }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  for (const path of [BASE, `${BASE}/*`, METRICS, `${METRICS}/*`]) app.use(path, requireSession(auth), requireCompany(db))

  type C = Context<{ Variables: CompanyVariables }>
  const allowed = (c: C, action: 'update' | 'delete') => can(c.var.company.role, 'targets', action)

  async function respond<S extends 200 | 201>(c: C, id: string, status: S) {
    const target = await readTarget(db, c.var.company.id, id, currentYear())
    return target ? c.json(target, status) : c.json(notFound, 404)
  }

  app.openapi(listRoute, async (c) => {
    const companyId = c.var.company.id
    const thisYear = currentYear()
    const [rows, metrics] = await Promise.all([targetRows(db, companyId), companyMetrics(db, companyId)])
    const targets = await withProgress(db, companyId, rows, thisYear, metrics)
    return c.json({ targets, metrics, thisYear }, 200)
  })

  app.openapi(baseYearsRoute, async (c) => {
    const scopes = c.req
      .valid('query')
      .scopes.split(',')
      .map((part) => Number(part.trim()))
    const list = normaliseScopes(scopes)
    if (list.length === 0 || list.length !== scopes.length) return c.json(invalid('Choose scopes 1, 2 or 3.'), 400)
    const thisYear = currentYear()
    const figures = await companyFigures(db, c.var.company.id, TARGET_LIMITS.firstYear, thisYear)
    return c.json({ years: baseYearOptions(figures, list, thisYear) }, 200)
  })

  app.openapi(historyRoute, async (c) => {
    const page = await targetHistory(db, c.var.company.id, c.req.valid('query'))
    return page ? c.json(page, 200) : c.json(invalid('Invalid cursor.'), 400)
  })

  app.openapi(createTargetRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const thisYear = currentYear()
    const parsed = parseInput(c.req.valid('json'), thisYear)
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const { input } = parsed
    const companyId = c.var.company.id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      if ((await countTargets(tx, companyId)) >= TARGET_LIMITS.perCompany) return { status: 'too_many' as const }
      const base = await baseFigures(tx, companyId, input)
      if (base.problem !== undefined) return { status: 'invalid' as const, message: base.problem }
      const [created] = await tx
        .insert(reductionTargets)
        .values({
          organizationId: companyId,
          ...input,
          baseKg: base.kg,
          baseMetricValue: base.metricValue,
          baseSetBy: userId,
          createdBy: userId,
          updatedBy: userId,
        })
        .returning({ id: reductionTargets.id })
      await recordEvent(tx, {
        companyId,
        targetId: created!.id,
        action: 'created',
        actorId: userId,
        details: { ...snapshot(input), baseYear: input.baseYear, targetYear: input.targetYear, reductionPercent: input.reductionPercent, baseKg: base.kg },
      })
      return { status: 'created' as const, id: created!.id }
    })

    if (result.status === 'too_many') {
      return c.json(
        { error: { code: 'too_many', message: `A company can keep ${TARGET_LIMITS.perCompany} targets. Delete archived ones first.` } },
        409,
      )
    }
    if (result.status === 'invalid') return c.json(invalid(result.message), 400)
    return respond(c, result.id, 201)
  })

  app.openapi(getRoute, async (c) => respond(c, c.req.valid('param').id, 200))

  app.openapi(patchRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const thisYear = currentYear()
    const { revision, reason, ...raw } = c.req.valid('json')
    const parsed = parseInput(raw, thisYear)
    if (parsed.problem !== undefined) return c.json(invalid(parsed.problem), 400)
    const { input } = parsed
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const current = await findTarget(tx, companyId, id, { lock: true })
      if (!current) return { status: 404 as const }
      if (current.archivedAt) return { status: 'archived' as const }
      if (current.version !== revision) return { status: 'changed' as const }
      const before = inputOf(current)
      const diff = changes(before, input)
      if (diff.changed.length === 0) return { status: 'same' as const }
      // A different base (scopes, kind, metric or year) means its figures are copied again
      const newBase = diff.changed.some((key) => (BASE_FIELDS as readonly string[]).includes(key))
      let base: { kg: number; metricValue: number | null } | null = null
      if (newBase) {
        const figures = await baseFigures(tx, companyId, input)
        if (figures.problem !== undefined) return { status: 'invalid' as const, message: figures.problem }
        base = figures
      }
      await tx
        .update(reductionTargets)
        .set({
          ...input,
          ...(base ? { baseKg: base.kg, baseMetricValue: base.metricValue, baseSetAt: sql`now()`, baseSetBy: userId } : {}),
          version: current.version + 1,
          updatedAt: sql`now()`,
          updatedBy: userId,
        })
        .where(eq(reductionTargets.id, id))
      await recordEvent(tx, {
        companyId,
        targetId: id,
        action: 'updated',
        actorId: userId,
        details: {
          ...snapshot(input),
          ...diff,
          reason: reason?.trim() || null,
          ...(base ? { baseKg: { before: current.baseKg, after: base.kg } } : {}),
        },
      })
      return { status: 'saved' as const }
    })

    if (result.status === 404) return c.json(notFound, 404)
    if (result.status === 'archived') return c.json(archivedError, 409)
    if (result.status === 'changed') return c.json(changedError, 409)
    if (result.status === 'invalid') return c.json(invalid(result.message), 400)
    return respond(c, id, 200)
  })

  app.openapi(rebaseRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const { revision, reason: rawReason } = c.req.valid('json')
    const reason = rawReason.trim()
    if (!reason) return c.json(invalid('Say why the base year changes (it goes into the history).'), 400)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const current = await findTarget(tx, companyId, id, { lock: true })
      if (!current) return { status: 404 as const }
      if (current.archivedAt) return { status: 'archived' as const }
      if (current.version !== revision) return { status: 'changed' as const }
      const base = await baseFigures(tx, companyId, inputOf(current))
      if (base.problem !== undefined) return { status: 'invalid' as const, message: base.problem }
      await tx
        .update(reductionTargets)
        .set({
          baseKg: base.kg,
          baseMetricValue: base.metricValue,
          baseSetAt: sql`now()`,
          baseSetBy: userId,
          version: current.version + 1,
          updatedAt: sql`now()`,
          updatedBy: userId,
        })
        .where(eq(reductionTargets.id, id))
      await recordEvent(tx, {
        companyId,
        targetId: id,
        action: 'rebased',
        actorId: userId,
        details: {
          ...snapshot(current),
          baseYear: current.baseYear,
          baseKg: { before: current.baseKg, after: base.kg },
          ...(current.kind === 'intensity' ? { baseMetricValue: { before: current.baseMetricValue, after: base.metricValue } } : {}),
          reason,
        },
      })
      return { status: 'saved' as const }
    })

    if (result.status === 404) return c.json(notFound, 404)
    if (result.status === 'archived') return c.json(archivedError, 409)
    if (result.status === 'changed') return c.json(changedError, 409)
    if (result.status === 'invalid') return c.json(invalid(result.message), 400)
    return respond(c, id, 200)
  })

  app.openapi(planRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const { revision, growthPercent: raw } = c.req.valid('json')
    const problem = growthProblem(raw)
    if (problem) return c.json(invalid(problem), 400)
    // Stored with two decimals; 0 is kept as 0 (people said "no growth"), null as "not entered"
    const growthPercent = raw === null ? null : Math.round(raw * 100) / 100
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      const current = await findTarget(tx, companyId, id, { lock: true })
      if (!current) return 404 as const
      if (current.archivedAt) return 'archived' as const
      if (current.version !== revision) return 'changed' as const
      if (current.bauGrowthPercent === growthPercent) return 'same' as const
      await tx
        .update(reductionTargets)
        .set({ bauGrowthPercent: growthPercent, version: current.version + 1, updatedAt: sql`now()`, updatedBy: userId })
        .where(eq(reductionTargets.id, id))
      await recordEvent(tx, {
        companyId,
        targetId: id,
        action: 'plan',
        actorId: userId,
        details: { ...snapshot(current), growthPercent: { before: current.bauGrowthPercent, after: growthPercent } },
      })
      return 'saved' as const
    })

    if (result === 404) return c.json(notFound, 404)
    if (result === 'archived') return c.json(archivedError, 409)
    if (result === 'changed') return c.json(changedError, 409)
    return respond(c, id, 200)
  })

  for (const action of ['archive', 'restore'] as const) {
    app.openapi(stateRoute(action), async (c) => {
      if (!allowed(c, 'update')) return c.json(forbidden, 403)
      const companyId = c.var.company.id
      const id = c.req.valid('param').id
      const userId = c.var.user.id
      const found = await db.transaction(async (tx) => {
        const current = await findTarget(tx, companyId, id, { lock: true })
        if (!current) return false
        // Already as asked (a double click, or someone else did it): nothing to do
        if (Boolean(current.archivedAt) === (action === 'archive')) return true
        await tx
          .update(reductionTargets)
          .set(
            action === 'archive'
              ? { archivedAt: sql`now()`, archivedBy: userId, version: current.version + 1 }
              : { archivedAt: null, archivedBy: null, version: current.version + 1 },
          )
          .where(eq(reductionTargets.id, id))
        await recordEvent(tx, {
          companyId,
          targetId: id,
          action: action === 'archive' ? 'archived' : 'restored',
          actorId: userId,
          details: snapshot(current),
        })
        return true
      })
      return found ? respond(c, id, 200) : c.json(notFound, 404)
    })
  }

  app.openapi(deleteRoute, async (c) => {
    if (!allowed(c, 'delete')) return c.json(forbidden, 403)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const result = await db.transaction(async (tx) => {
      const current = await findTarget(tx, companyId, id, { lock: true })
      if (!current) return 404 as const
      if (!current.archivedAt) return 'not_archived' as const
      await tx.delete(reductionTargets).where(eq(reductionTargets.id, id))
      await recordEvent(tx, { companyId, targetId: null, action: 'deleted', actorId: userId, details: snapshot(current) })
      return 'deleted' as const
    })
    if (result === 404) return c.json(notFound, 404)
    if (result === 'not_archived') {
      return c.json({ error: { code: 'not_archived', message: 'Archive the target before deleting it.' } }, 409)
    }
    return c.json({ deleted: true as const }, 200)
  })

  /** One metric as the API shows it (after a change) */
  async function metricResponse(companyId: string, id: string) {
    return (await companyMetrics(db, companyId)).find((metric) => metric.id === id) ?? null
  }

  const nameTaken = (name: string) => ({
    error: { code: 'name_taken', message: `There is already a business metric called ${name}.` },
  })

  async function nameInUse(tx: Transaction, companyId: string, name: string, exceptId?: string) {
    const [row] = await tx
      .select({ id: businessMetrics.id })
      .from(businessMetrics)
      .where(
        and(
          eq(businessMetrics.organizationId, companyId),
          sql`lower(${businessMetrics.name}) = lower(${name})`,
          exceptId ? sql`${businessMetrics.id} <> ${exceptId}` : undefined,
        ),
      )
    return Boolean(row)
  }

  app.openapi(createMetricRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const raw = c.req.valid('json')
    const input = { name: raw.name.trim(), unit: raw.unit.trim() }
    const problem = metricProblem(input)
    if (problem) return c.json(invalid(problem.message), 400)
    const companyId = c.var.company.id
    const userId = c.var.user.id
    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const [{ count } = { count: 0 }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(businessMetrics)
        .where(eq(businessMetrics.organizationId, companyId))
      if (count >= METRIC_LIMITS.perCompany) return { status: 'too_many' as const }
      if (await nameInUse(tx, companyId, input.name)) return { status: 'taken' as const }
      const [created] = await tx
        .insert(businessMetrics)
        .values({ organizationId: companyId, ...input, createdBy: userId, updatedBy: userId })
        .returning({ id: businessMetrics.id })
      await recordEvent(tx, { companyId, targetId: null, action: 'metric_created', actorId: userId, details: input })
      return { status: 'created' as const, id: created!.id }
    })
    if (result.status === 'too_many') {
      return c.json({ error: { code: 'too_many', message: `A company can keep ${METRIC_LIMITS.perCompany} business metrics.` } }, 409)
    }
    if (result.status === 'taken') return c.json(nameTaken(input.name), 409)
    return c.json((await metricResponse(companyId, result.id))!, 201)
  })

  app.openapi(patchMetricRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const raw = c.req.valid('json')
    const input = { name: raw.name.trim(), unit: raw.unit.trim() }
    const problem = metricProblem(input)
    if (problem) return c.json(invalid(problem.message), 400)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const current = await findMetric(tx, companyId, id, { lock: true })
      if (!current) return 404 as const
      if (current.name === input.name && current.unit === input.unit) return 'same' as const
      if (await nameInUse(tx, companyId, input.name, id)) return 'taken' as const
      await tx
        .update(businessMetrics)
        .set({ ...input, updatedAt: sql`now()`, updatedBy: userId })
        .where(eq(businessMetrics.id, id))
      await recordEvent(tx, {
        companyId,
        targetId: null,
        action: 'metric_updated',
        actorId: userId,
        details: { ...input, before: { name: current.name, unit: current.unit } },
      })
      return 'saved' as const
    })
    if (result === 404) return c.json(metricNotFound, 404)
    if (result === 'taken') return c.json(nameTaken(input.name), 409)
    return c.json((await metricResponse(companyId, id))!, 200)
  })

  app.openapi(deleteMetricRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id
    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const current = await findMetric(tx, companyId, id, { lock: true })
      if (!current) return 404 as const
      const [used] = await tx
        .select({ id: reductionTargets.id })
        .from(reductionTargets)
        .where(and(eq(reductionTargets.organizationId, companyId), eq(reductionTargets.metricId, id)))
        .limit(1)
      if (used) return 'in_use' as const
      await tx.delete(businessMetrics).where(eq(businessMetrics.id, id))
      await recordEvent(tx, {
        companyId,
        targetId: null,
        action: 'metric_deleted',
        actorId: userId,
        details: { name: current.name, unit: current.unit },
      })
      return 'deleted' as const
    })
    if (result === 404) return c.json(metricNotFound, 404)
    if (result === 'in_use') {
      return c.json(
        { error: { code: 'in_use', message: 'A target uses this metric (archived ones count too). Delete those targets first.' } },
        409,
      )
    }
    return c.json({ deleted: true as const }, 200)
  })

  app.openapi(metricValuesRoute, async (c) => {
    if (!allowed(c, 'update')) return c.json(forbidden, 403)
    const { values } = c.req.valid('json')
    const thisYear = currentYear()
    const years = new Set<number>()
    for (const { year, value } of values) {
      if (year < TARGET_LIMITS.firstYear || year > thisYear) {
        return c.json(invalid(`Years run from ${TARGET_LIMITS.firstYear} to ${thisYear}.`), 400)
      }
      if (years.has(year)) return c.json(invalid(`${year} is there twice.`), 400)
      years.add(year)
      const problem = value === null ? null : metricValueProblem(value)
      if (problem) return c.json(invalid(`${year}: ${problem}`), 400)
    }
    const companyId = c.var.company.id
    const id = c.req.valid('param').id
    const userId = c.var.user.id

    const result = await db.transaction(async (tx) => {
      await lockCompanyTargets(tx, companyId)
      const metric = await findMetric(tx, companyId, id, { lock: true })
      if (!metric) return { status: 404 as const }
      const existing = new Map(
        (
          await tx
            .select({ year: businessMetricValues.year, value: businessMetricValues.value })
            .from(businessMetricValues)
            .where(and(eq(businessMetricValues.metricId, id), inArray(businessMetricValues.year, [...years])))
        ).map((row) => [row.year, row.value]),
      )
      const changed = values.filter(({ year, value }) => (existing.get(year) ?? null) !== value)
      if (changed.length === 0) return { status: 'same' as const }

      // A target's base year value can't disappear: its intensity would have nothing to divide by
      const cleared = changed.filter((change) => change.value === null).map((change) => change.year)
      if (cleared.length) {
        const [base] = await tx
          .select({ name: reductionTargets.name, baseYear: reductionTargets.baseYear })
          .from(reductionTargets)
          .where(
            and(
              eq(reductionTargets.organizationId, companyId),
              eq(reductionTargets.metricId, id),
              inArray(reductionTargets.baseYear, cleared),
            ),
          )
          .limit(1)
        if (base) return { status: 'base_year' as const, ...base }
      }

      const set = changed.filter((change) => change.value !== null)
      if (set.length) {
        await tx
          .insert(businessMetricValues)
          .values(set.map(({ year, value }) => ({ metricId: id, organizationId: companyId, year, value: value!, updatedBy: userId })))
          .onConflictDoUpdate({
            target: [businessMetricValues.metricId, businessMetricValues.year],
            set: { value: sql`excluded.value`, updatedAt: sql`now()`, updatedBy: userId },
          })
      }
      if (cleared.length) {
        await tx
          .delete(businessMetricValues)
          .where(and(eq(businessMetricValues.metricId, id), inArray(businessMetricValues.year, cleared)))
      }
      await recordEvent(tx, {
        companyId,
        targetId: null,
        action: 'metric_values',
        actorId: userId,
        details: {
          name: metric.name,
          unit: metric.unit,
          values: changed
            .map(({ year, value }) => ({ year, before: existing.get(year) ?? null, after: value }))
            .sort((a, b) => a.year - b.year),
        },
      })
      return { status: 'saved' as const }
    })

    if (result.status === 404) return c.json(metricNotFound, 404)
    if (result.status === 'base_year') {
      return c.json(
        {
          error: {
            code: 'base_year',
            message: `${result.baseYear} is the base year of "${result.name}", so its value can't be removed. Change it instead.`,
          },
        },
        409,
      )
    }
    return c.json((await metricResponse(companyId, id))!, 200)
  })

  return app
}
