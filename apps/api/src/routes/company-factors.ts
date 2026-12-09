import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi'
import type { Database } from '@hub/db'
import { latestReportablePeriod } from '@hub/shared/emissions'
import { FACTOR_ORIGINS, OWN_FACTOR_LIMITS, tidyText } from '@hub/shared/factors'
import { can } from '@hub/shared/permissions'
import type { CompanyVariables } from '../auth/require-company'
import {
  archivedSources,
  createOwnSource,
  deleteOwnSource,
  factorHistory,
  ownSourceNames,
  removeOwnValue,
  renameOwnSource,
  setOwnValues,
  sourceFactors,
  type OwnValue,
  type Refusal,
} from '../factors/own-factors'
import { errorResponse, forbidden } from './common'

/*
  The active company's own emission sources and factors (the rules are in
  factors/own-factors.ts). Registered on the company router, which already
  checks the session and the company.

    GET    /api/v1/company/own-sources/archived                      own sources not tracked any more (max 300)
    GET    /api/v1/company/own-sources/names                         categories and units the own sources use
    POST   /api/v1/company/own-sources                               Admin, Manager: add a source with its first factor
    PATCH  /api/v1/company/own-sources/{sourceId}                    Admin, Manager: rename
    DELETE /api/v1/company/own-sources/{sourceId}                    Admin, Manager: delete (only without entries)
    GET    /api/v1/company/sources/{sourceId}/factors                own values + the built-in ones
    PUT    /api/v1/company/sources/{sourceId}/factors                Admin, Manager: set the value of a unit and year
    DELETE /api/v1/company/sources/{sourceId}/factors/{factorId}     Admin, Manager: remove one
    GET    /api/v1/company/sources/{sourceId}/factors/history        who changed what, 20 per page

  Archiving is DELETE /v1/company/sources/{sourceId} (stop tracking), restoring
  is POST /v1/company/sources (track again).
*/

const LIMITS = OWN_FACTOR_LIMITS
const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } })

/** Tidied first (no line breaks or double spaces), then checked */
const text = (max: number, empty: string) => z.string().overwrite(tidyText).min(1, empty).max(max)

const ValueSchema = z.object({
  year: z
    .number()
    .int()
    .min(LIMITS.firstYear)
    .refine(
      (year) => year <= Number(latestReportablePeriod().slice(0, 4)),
      { error: "The year can't be in the future" },
    )
    .openapi({ example: 2025 }),
  kgCo2ePerUnit: z
    .number()
    .min(0, "A factor can't be negative")
    .max(LIMITS.maxValue, 'That factor looks too large')
    .openapi({ example: 0.74 }),
  reference: text(LIMITS.referenceLength, 'Say where the value comes from').openapi({
    example: 'Supplier certificate 2025',
  }),
  notes: z
    .string()
    .trim()
    .max(LIMITS.notesLength)
    .nullish()
    .transform((value) => (value ? value : null)),
})

/**
 * More years with the same reference and notes as `value` (e.g. a supplier's
 * report with several years): saved together, in one go. The years must all
 * be different.
 */
const OtherYearsSchema = z
  .array(ValueSchema.pick({ year: true, kgCo2ePerUnit: true }))
  .max(LIMITS.yearsAtOnce - 1)
  .optional()
  .openapi({ example: [{ year: 2024, kgCo2ePerUnit: 0.71 }] })

/** `value` and `otherYears` as a list of values; null when a year is there twice */
function valuesOf({ value, otherYears = [] }: { value: OwnValue; otherYears?: { year: number; kgCo2ePerUnit: number }[] }) {
  const values = [value, ...otherYears.map((other) => ({ ...other, reference: value.reference, notes: value.notes }))]
  return new Set(values.map((one) => one.year)).size === values.length ? values : null
}

const sameYearTwice = { error: { code: 'invalid_request', message: 'Each year can have only one factor here. Remove the repeated year.' } }

const NamesSchema = z.object({
  category: text(LIMITS.categoryLength, 'Enter a category'),
  name: text(LIMITS.nameLength, 'Enter a name'),
})

const PersonSchema = z.object({ id: z.string(), name: z.string() }).nullable()

const ArchivedSourceSchema = z
  .object({
    id: z.uuid(),
    scope: z.number().int(),
    category: z.string(),
    name: z.string(),
    unit: z.string(),
    /** Entries use it, so it can't be deleted */
    used: z.boolean(),
  })
  .openapi('ArchivedSource')

const SourceFactorsSchema = z
  .object({
    source: z.object({
      id: z.uuid(),
      scope: z.number().int(),
      category: z.string(),
      name: z.string(),
      own: z.boolean(),
      tracked: z.boolean(),
    }),
    /** The units a value can be set for */
    units: z.array(z.string()),
    /** The company's own values, newest year first */
    values: z.array(
      z.object({
        id: z.uuid(),
        unit: z.string(),
        year: z.number().int(),
        kgCo2ePerUnit: z.number(),
        reference: z.string(),
        notes: z.string().nullable(),
        updatedAt: z.string(),
        updatedBy: PersonSchema,
      }),
    ),
    /** The built-in factors of every year, newest first (empty for an own source) */
    builtIn: z.array(
      z.object({
        unit: z.string(),
        year: z.number().int(),
        kgCo2ePerUnit: z.number(),
        origin: z.enum(FACTOR_ORIGINS),
      }),
    ),
  })
  .openapi('SourceFactors')

const errors = {
  400: errorResponse('Invalid request'),
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed'),
  404: errorResponse('Not found'),
  409: errorResponse("The company's data doesn't allow it (see the message)"),
}
const sourceParam = z.object({ sourceId: z.uuid() })

const archivedRoute = createRoute({
  method: 'get',
  path: '/v1/company/own-sources/archived',
  tags: ['Company'],
  summary: "The company's own sources it no longer tracks",
  responses: {
    200: { description: 'At most 300', ...json(z.object({ sources: z.array(ArchivedSourceSchema) })) },
    401: errors[401],
    403: errors[403],
  },
})

const namesRoute = createRoute({
  method: 'get',
  path: '/v1/company/own-sources/names',
  tags: ['Company'],
  summary: "The categories and units the company's own sources use (archived ones too)",
  description: 'Suggestions for the next own source, next to the built-in categories.',
  responses: {
    200: {
      description: 'Sorted; at most one category per scope and name',
      ...json(
        z
          .object({
            categories: z.array(z.object({ scope: z.number().int().min(1).max(3), category: z.string() })),
            units: z.array(z.string()),
          })
          .openapi('OwnSourceNames'),
      ),
    },
    401: errors[401],
    403: errors[403],
  },
})

const createSourceRoute = createRoute({
  method: 'post',
  path: '/v1/company/own-sources',
  tags: ['Company'],
  summary: 'Add an emission source of your own, with its first factor (Admin, Manager)',
  request: {
    body: json(
      NamesSchema.extend({
        scope: z.number().int().min(1).max(3),
        unit: text(LIMITS.unitLength, 'Enter a unit'),
        value: ValueSchema,
        otherYears: OtherYearsSchema,
      }),
    ),
  },
  responses: {
    201: { description: 'Added, and tracked by the company', ...json(z.object({ id: z.uuid() })) },
    ...errors,
  },
})

const renameRoute = createRoute({
  method: 'patch',
  path: '/v1/company/own-sources/{sourceId}',
  tags: ['Company'],
  summary: 'Rename one of your own sources (Admin, Manager)',
  request: { params: sourceParam, body: json(NamesSchema) },
  responses: { 200: { description: 'Renamed', ...json(z.object({ id: z.uuid() })) }, ...errors },
})

const deleteSourceRoute = createRoute({
  method: 'delete',
  path: '/v1/company/own-sources/{sourceId}',
  tags: ['Company'],
  summary: 'Delete one of your own sources, if it has no entries (Admin, Manager)',
  request: { params: sourceParam },
  responses: { 204: { description: 'Deleted' }, ...errors },
})

const factorsRoute = createRoute({
  method: 'get',
  path: '/v1/company/sources/{sourceId}/factors',
  tags: ['Company'],
  summary: "A source's factors: the company's own values and the built-in ones",
  request: { params: sourceParam },
  responses: { 200: { description: 'The factors', ...json(SourceFactorsSchema) }, ...errors },
})

const setFactorRoute = createRoute({
  method: 'put',
  path: '/v1/company/sources/{sourceId}/factors',
  tags: ['Company'],
  summary: 'Set your own factor for a unit and year, or several years (Admin, Manager)',
  description:
    'Adds the value, or replaces the one for the same unit and year. It is used for that year, and for years without a value when it is the closest (factor-values.ts). `otherYears` adds more years with the same reference and notes, in one go. Existing entries never change.',
  request: {
    params: sourceParam,
    body: json(ValueSchema.extend({ unit: text(LIMITS.unitLength, 'Enter a unit'), otherYears: OtherYearsSchema })),
  },
  responses: {
    200: {
      description: 'Saved (changed: false if nothing was different; saved = how many years were added or changed)',
      ...json(z.object({ changed: z.boolean(), saved: z.number().int() })),
    },
    ...errors,
  },
})

const removeFactorRoute = createRoute({
  method: 'delete',
  path: '/v1/company/sources/{sourceId}/factors/{factorId}',
  tags: ['Company'],
  summary: 'Remove one of your own factors (Admin, Manager)',
  request: { params: sourceParam.extend({ factorId: z.uuid() }) },
  responses: { 204: { description: 'Removed' }, ...errors },
})

const historyRoute = createRoute({
  method: 'get',
  path: '/v1/company/sources/{sourceId}/factors/history',
  tags: ['Company'],
  summary: "Who changed a source's own factors, and how",
  request: { params: sourceParam, query: z.object({ cursor: z.string().max(200).optional() }) },
  responses: {
    200: {
      description: 'Newest first, 20 per page',
      ...json(
        z.object({
          items: z.array(
            z.object({
              id: z.uuid(),
              action: z.string(),
              actor: PersonSchema,
              details: z.record(z.string(), z.unknown()),
              createdAt: z.string(),
            }),
          ),
          nextCursor: z.string().nullable(),
        }),
      ),
    },
    ...errors,
  },
})

const notFound = { error: { code: 'not_found', message: 'This emission source does not exist.' } }
const refusal = ({ refused: { code, message } }: Refusal) => ({ error: { code, message } })

export function registerCompanyFactorRoutes(
  app: OpenAPIHono<{ Variables: CompanyVariables }>,
  { db, maxTracked }: { db: Database; maxTracked: number },
) {
  app.openapi(archivedRoute, async (c) => c.json({ sources: await archivedSources(db, c.var.company.id) }, 200))
  app.openapi(namesRoute, async (c) => c.json(await ownSourceNames(db, c.var.company.id), 200))

  app.openapi(createSourceRoute, async (c) => {
    if (!can(c.var.company.role, 'sources', 'update')) return c.json(forbidden, 403)
    const { value, otherYears, ...source } = c.req.valid('json')
    const values = valuesOf({ value, otherYears })
    if (!values) return c.json(sameYearTwice, 400)
    const result = await createOwnSource(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      source: { ...source, values },
      maxTracked,
    })
    return 'refused' in result ? c.json(refusal(result), result.refused.status) : c.json(result, 201)
  })

  app.openapi(renameRoute, async (c) => {
    if (!can(c.var.company.role, 'sources', 'update')) return c.json(forbidden, 403)
    const result = await renameOwnSource(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      sourceId: c.req.valid('param').sourceId,
      ...c.req.valid('json'),
    })
    return 'refused' in result ? c.json(refusal(result), result.refused.status) : c.json(result, 200)
  })

  app.openapi(deleteSourceRoute, async (c) => {
    if (!can(c.var.company.role, 'sources', 'update')) return c.json(forbidden, 403)
    const result = await deleteOwnSource(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      sourceId: c.req.valid('param').sourceId,
    })
    return 'refused' in result ? c.json(refusal(result), result.refused.status) : c.body(null, 204)
  })

  app.openapi(factorsRoute, async (c) => {
    const factors = await sourceFactors(db, c.var.company.id, c.req.valid('param').sourceId)
    return factors ? c.json(factors, 200) : c.json(notFound, 404)
  })

  app.openapi(setFactorRoute, async (c) => {
    if (!can(c.var.company.role, 'sources', 'update')) return c.json(forbidden, 403)
    const { unit, otherYears, ...value } = c.req.valid('json')
    const values = valuesOf({ value, otherYears })
    if (!values) return c.json(sameYearTwice, 400)
    const result = await setOwnValues(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      sourceId: c.req.valid('param').sourceId,
      unit,
      values,
    })
    return 'refused' in result ? c.json(refusal(result), result.refused.status) : c.json(result, 200)
  })

  app.openapi(removeFactorRoute, async (c) => {
    if (!can(c.var.company.role, 'sources', 'update')) return c.json(forbidden, 403)
    const result = await removeOwnValue(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      ...c.req.valid('param'),
    })
    return 'refused' in result ? c.json(refusal(result), result.refused.status) : c.body(null, 204)
  })

  app.openapi(historyRoute, async (c) => {
    const history = await factorHistory(
      db,
      c.var.company.id,
      c.req.valid('param').sourceId,
      c.req.valid('query').cursor,
    )
    if (history === 'bad-cursor') {
      return c.json({ error: { code: 'invalid_request', message: 'cursor: Invalid cursor' } }, 400)
    }
    return history ? c.json(history, 200) : c.json(notFound, 404)
  })
}
