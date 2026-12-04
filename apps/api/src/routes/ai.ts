import { createRoute, z } from '@hono/zod-openapi'
import { bodyLimit } from 'hono/body-limit'
import type { Database } from '@hub/db'
import { AI_LIMITS, AI_MODES, AI_PROVIDERS, OWN_KEY_PROVIDERS, parseApiKey } from '@hub/shared/ai'
import { can } from '@hub/shared/permissions'
import type { AiConfig } from '../ai/config'
import { testConnection } from '../ai/run'
import { checkNewKey, readAiSettings, removeOwnKey, saveOwnKey, savedConnection, updateAiSettings } from '../ai/settings'
import type { ApiError } from '../app'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import { createRouter, errorResponse, forbidden } from './common'

/*
  The active company's AI settings (the rules are in ai/settings.ts).

    GET    /api/v1/ai/settings   Admin, Manager (key details: Admin)
    PATCH  /api/v1/ai/settings   Admin: off / our AI / own key, the model, the monthly limit
    PUT    /api/v1/ai/key        Admin: test a key, save it only if it works, and use it
    POST   /api/v1/ai/key/test   Admin: test the saved key again
    DELETE /api/v1/ai/key        Admin

  No answer ever contains a key, only its last four characters.
*/

const SettingsSchema = z
  .object({
    mode: z.enum(AI_MODES),
    /** Our AI; null when this server doesn't have it */
    hub: z
      .object({
        provider: z.enum(AI_PROVIDERS),
        modelLabel: z.string(),
        /** Off for everyone for now, or everyone's budget for this month is used up */
        paused: z.boolean(),
        allowanceUsd: z.number(),
        usedUsd: z.number(),
      })
      .nullable(),
    /** Own API keys; null when this server can't store them */
    own: z
      .object({
        models: z.array(
          z.object({ provider: z.enum(OWN_KEY_PROVIDERS), id: z.string(), label: z.string(), tested: z.boolean() }),
        ),
        model: z.string().nullable(),
        monthlyLimitUsd: z.number().nullable(),
        /** Worked out from the tokens used: the provider's bill is what counts */
        usedUsd: z.number(),
        key: z
          .object({
            provider: z.enum(OWN_KEY_PROVIDERS),
            /** null unless you manage AI */
            details: z
              .object({ lastFour: z.string(), addedAt: z.string(), addedBy: z.string().nullable() })
              .nullable(),
          })
          .nullable(),
      })
      .nullable(),
    /** When the month's numbers start again */
    resetsAt: z.string(),
  })
  .openapi('AiSettings')

const settingsResponse = {
  description: 'The AI settings',
  content: { 'application/json': { schema: SettingsSchema } },
}

const errors = {
  400: errorResponse('Invalid request, or the provider refused the key'),
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed'),
  409: errorResponse("Not possible with this server's or the company's settings"),
}
/** Requests that call the provider can also fail there */
const callErrors = {
  ...errors,
  429: errorResponse('Too many requests'),
  502: errorResponse("The AI provider couldn't answer"),
}

const getRoute = createRoute({
  method: 'get',
  path: '/v1/ai/settings',
  tags: ['AI'],
  summary: "The company's AI settings and this month's use (Admin, Manager)",
  responses: { 200: settingsResponse, 401: errors[401], 403: errors[403] },
})

const updateRoute = createRoute({
  method: 'patch',
  path: '/v1/ai/settings',
  tags: ['AI'],
  summary: 'Turn AI on or off, choose the model for the own key, or its monthly limit (Admin)',
  request: {
    body: {
      content: {
        'application/json': {
          schema: z
            .object({
              mode: z.enum(AI_MODES).optional(),
              /** Needed to turn AI on: the person saw what is sent, and to whom */
              agreed: z.boolean().optional(),
              model: z.string().max(200).optional(),
              /** null = no limit */
              monthlyLimitUsd: z
                .number()
                .min(AI_LIMITS.minMonthlyUsd)
                .max(AI_LIMITS.maxMonthlyUsd)
                .multipleOf(0.01)
                .nullable()
                .optional(),
            })
            .strict(),
        },
      },
    },
  },
  responses: { 200: settingsResponse, ...errors },
})

const saveKeyRoute = createRoute({
  method: 'put',
  path: '/v1/ai/key',
  tags: ['AI'],
  summary: 'Test an API key, save it if it works, and start using it (Admin)',
  request: {
    body: {
      content: {
        'application/json': {
          schema: z
            .object({
              provider: z.enum(OWN_KEY_PROVIDERS),
              model: z.string().min(1).max(200),
              /** Checked in the handler: a validation error must never repeat the key */
              apiKey: z.string(),
              /** The person saw what is sent, and to whom */
              agreed: z.literal(true),
            })
            .strict(),
        },
      },
    },
  },
  responses: { 200: settingsResponse, ...callErrors },
})

const testKeyRoute = createRoute({
  method: 'post',
  path: '/v1/ai/key/test',
  tags: ['AI'],
  summary: 'Test the saved API key with one tiny request (Admin)',
  responses: { 204: { description: 'It works' }, ...callErrors },
})

const removeKeyRoute = createRoute({
  method: 'delete',
  path: '/v1/ai/key',
  tags: ['AI'],
  summary: 'Delete the API key; AI is off afterwards if it was in use (Admin)',
  responses: { 200: settingsResponse, 401: errors[401], 403: errors[403] },
})

export function aiRoutes({ db, auth, ai }: { db: Database; auth: Auth; ai: AiConfig }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  app.use(
    '/v1/ai/*',
    bodyLimit({
      maxSize: 16 * 1024,
      onError: (c) => c.json<ApiError>({ error: { code: 'too_large', message: 'This request is too large.' } }, 413),
    }),
    requireSession(auth),
    requireCompany(db),
    async (c, next) => {
      const needed = c.req.method === 'GET' ? can(c.var.company.role, 'reports', 'update') : can(c.var.company.role, 'ai', 'manage')
      if (!needed) return c.json(forbidden, 403)
      await next()
    },
  )

  const settingsFor = (company: CompanyVariables['company']) =>
    readAiSettings(db, ai, company.id, { keyDetails: can(company.role, 'ai', 'manage') })

  app.openapi(getRoute, async (c) => c.json(await settingsFor(c.var.company), 200))

  app.openapi(updateRoute, async (c) => {
    const result = await updateAiSettings(db, ai, {
      companyId: c.var.company.id,
      actorId: c.var.user.id,
      changes: c.req.valid('json'),
    })
    if ('refused' in result) {
      const { status, ...error } = result.refused
      return c.json({ error }, status)
    }
    return c.json(await settingsFor(c.var.company), 200)
  })

  app.openapi(saveKeyRoute, async (c) => {
    const { provider, model, apiKey: pasted } = c.req.valid('json')
    const who = { companyId: c.var.company.id, userId: c.var.user.id }
    const parsed = parseApiKey(pasted)
    if (!parsed.ok) return c.json({ error: { code: 'invalid_request', message: parsed.message } }, 400)
    const problem = checkNewKey(ai, { provider, model })
    if (problem) {
      const { status, ...error } = problem.refused
      return c.json({ error }, status)
    }

    const test = await testConnection({ db, ai }, {
      ...who,
      candidate: { provider, model, apiKey: parsed.key },
      saved: false,
    })
    if (!test.ok) {
      const { status, ...error } = test.failure
      return c.json({ error }, status)
    }

    const saved = await saveOwnKey(db, ai, {
      companyId: who.companyId,
      actorId: who.userId,
      provider,
      model,
      apiKey: parsed.key,
    })
    if ('refused' in saved) {
      const { status, ...error } = saved.refused
      return c.json({ error }, status)
    }
    return c.json(await settingsFor(c.var.company), 200)
  })

  app.openapi(testKeyRoute, async (c) => {
    const connection = await savedConnection(db, ai, c.var.company.id)
    if ('refused' in connection) {
      const { status, ...error } = connection.refused
      return c.json({ error }, status)
    }
    const test = await testConnection(
      { db, ai },
      { companyId: c.var.company.id, userId: c.var.user.id, candidate: connection, saved: true },
    )
    if (!test.ok) {
      const { status, ...error } = test.failure
      return c.json({ error }, status)
    }
    return c.body(null, 204)
  })

  app.openapi(removeKeyRoute, async (c) => {
    await removeOwnKey(db, { companyId: c.var.company.id, actorId: c.var.user.id })
    return c.json(await settingsFor(c.var.company), 200)
  })

  return app
}
