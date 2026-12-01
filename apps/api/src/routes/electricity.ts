import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi'
import type { Database } from '@hub/db'
import { ELECTRICITY_REGIONS, GRID_REGIONS } from '@hub/shared/factors'
import { can } from '@hub/shared/permissions'
import type { CompanyVariables } from '../auth/require-company'
import { applyElectricity, previewElectricity, type ApplyResult } from '../factors/electricity'
import { errorResponse, forbidden } from './common'

/*
  The active company's electricity grid (Admin only; the rules are in
  factors/electricity.ts). Registered on the company router, which already
  checks the session and the company.

    GET  /api/v1/company/electricity?region=peninsular   what choosing this grid would change
    POST /api/v1/company/electricity                     choose it, and move the chosen entries to it
*/

const PreviewSchema = z
  .object({
    region: z.enum(ELECTRICITY_REGIONS),
    currentRegion: z.string().nullable(),
    /** Entries recorded with other grids' built-in factors, per grid */
    grids: z.array(
      z.object({
        region: z.enum(GRID_REGIONS),
        source: z.string(),
        entries: z.number().int(),
        verified: z.number().int(),
        /** The amounts leave out rejected entries, as every total does */
        kwh: z.number(),
        currentKg: z.number(),
        newKg: z.number(),
      }),
    ),
    startsTracking: z.boolean(),
    stopsTrackingUk: z.boolean(),
    /** Moved verified entries go back to Pending (false: verified again automatically) */
    requireVerification: z.boolean(),
    /** Send it back with POST: it only applies if nothing changed since */
    token: z.string(),
  })
  .openapi('ElectricityPreview')

const responses = {
  400: errorResponse('Invalid request'),
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed'),
}

const previewRoute = createRoute({
  method: 'get',
  path: '/v1/company/electricity',
  tags: ['Company'],
  summary: 'What choosing an electricity grid would change (Admin)',
  request: { query: z.object({ region: z.enum(ELECTRICITY_REGIONS) }) },
  responses: {
    200: { description: 'The preview', content: { 'application/json': { schema: PreviewSchema } } },
    ...responses,
  },
})

const applyRoute = createRoute({
  method: 'post',
  path: '/v1/company/electricity',
  tags: ['Company'],
  summary: 'Choose the electricity grid and move existing entries to it (Admin)',
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            region: z.enum(ELECTRICITY_REGIONS),
            /** The grids (from the preview) whose entries move to the new one; empty: only new entries use it */
            move: z.array(z.enum(GRID_REGIONS)).max(GRID_REGIONS.length),
            token: z.string().min(1).max(100),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Done',
      content: {
        'application/json': {
          schema: z.object({
            moved: z.number().int(),
            /** Verified entries that are Pending again */
            reopened: z.number().int(),
          }),
        },
      },
    },
    ...responses,
    409: errorResponse('Something changed since the preview'),
  },
})

type Failure = Extract<ApplyResult, { ok: false }>['reason']

export function registerElectricityRoutes(
  app: OpenAPIHono<{ Variables: CompanyVariables }>,
  { db, maxTracked }: { db: Database; maxTracked: number },
) {
  const failures: Record<Failure, { status: 400 | 409; code: string; message: string }> = {
    changed: {
      status: 409,
      code: 'check_changed',
      message: 'Your entries or factors changed in the meantime. Check the new totals and confirm again.',
    },
    nothing_to_move: {
      status: 400,
      code: 'nothing_to_move',
      message: 'One of the chosen grids has no entries that can move.',
    },
    too_many_sources: {
      status: 400,
      code: 'too_many_sources',
      message: `A company can track up to ${maxTracked} emission sources. Remove some you don't use first.`,
    },
  }

  app.openapi(previewRoute, async (c) => {
    if (!can(c.var.company.role, 'organization', 'update')) return c.json(forbidden, 403)
    return c.json(await previewElectricity(db, c.var.company.id, c.req.valid('query').region), 200)
  })

  app.openapi(applyRoute, async (c) => {
    if (!can(c.var.company.role, 'organization', 'update')) return c.json(forbidden, 403)
    const result = await applyElectricity(db, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      ...c.req.valid('json'),
      maxTracked,
    })
    if (result.ok) return c.json({ moved: result.moved, reopened: result.reopened }, 200)
    const { status, ...error } = failures[result.reason]
    return c.json({ error }, status)
  })
}
