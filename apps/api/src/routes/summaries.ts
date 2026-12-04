import { createRoute, z } from '@hono/zod-openapi'
import { bodyLimit } from 'hono/body-limit'
import type { Context } from 'hono'
import type { Database } from '@hub/db'
import { AI_PROVIDERS } from '@hub/shared/ai'
import { can } from '@hub/shared/permissions'
import { SUMMARY_LANGUAGES, SUMMARY_LIMITS, SUMMARY_STATUSES } from '@hub/shared/summaries'
import type { AiConfig } from '../ai/config'
import { activeProvider } from '../ai/settings'
import type { ApiError } from '../app'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import {
  approveSummary,
  declineProposal,
  draftSummary,
  editSummary,
  previewFacts,
  readSummary,
  summaryHistory,
  updateFigures,
  useProposal as acceptProposal,
  type Refused,
} from '../summaries/store'
import { createRouter, currentYear, errorResponse, forbidden } from './common'
import { invalid, yearParam } from './report-common'

/*
  The written emissions summary of the active company (the rules are in
  summaries/store.ts). Everyone in the company reads an approved one; only
  Admins and Managers (reports:update) see and do the rest.

    GET  /api/v1/emissions-summaries/{year}                the summary, a waiting draft, and who gets the data
    GET  /api/v1/emissions-summaries/{year}/preview        exactly which facts a draft would send
    POST /api/v1/emissions-summaries/{year}/draft          write one with AI, or change the text with AI
    POST /api/v1/emissions-summaries/{year}/draft/use      replace the text with the waiting draft
    POST /api/v1/emissions-summaries/{year}/draft/decline  keep the text
    PUT  /api/v1/emissions-summaries/{year}                edit the text
    POST /api/v1/emissions-summaries/{year}/figures        fill in the year's current figures
    POST /api/v1/emissions-summaries/{year}/approve
    GET  /api/v1/emissions-summaries/{year}/history        newest first, keyset pages

  Every change answers with the new state of the page (like GET).
*/

const BASE = '/v1/emissions-summaries/{year}'

const FactSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: z.enum(['figure', 'text']),
  value: z.string(),
})
const ParagraphSchema = z.object({
  /** Figures as placeholders: {{F1}} */
  text: z.string(),
  sources: z.array(z.string()),
})
const HighlightSchema = z.object({
  /** Send it back with /approve once someone has checked this point */
  key: z.string(),
  /** Position in the text, from 0; null: all of it */
  paragraph: z.number().int().nullable(),
  code: z.string(),
  detail: z.string(),
})
const TextSchema = {
  language: z.enum(SUMMARY_LANGUAGES),
  paragraphs: z.array(ParagraphSchema),
  /** What the text was written from */
  facts: z.array(FactSchema),
  /** What the AI said the facts don't give */
  missing: z.array(z.string()),
  /** Points to fix, or to check and confirm, before approving */
  highlights: z.array(HighlightSchema),
}

const PageSchema = z
  .object({
    year: z.number().int(),
    verifiedEntries: z.number().int(),
    /** Not in the summary */
    pendingEntries: z.number().int(),
    /** Who gets the data when someone drafts; null: AI is off, or you can't use it */
    aiProvider: z.enum(AI_PROVIDERS).nullable(),
    /** Members only get an approved one */
    summary: z
      .object({
        ...TextSchema,
        status: z.enum(SUMMARY_STATUSES),
        /** Send it with every change */
        version: z.number().int(),
        updatedAt: z.string(),
        updatedBy: z.string().nullable(),
        approvedAt: z.string().nullable(),
        approvedBy: z.string().nullable(),
      })
      .nullable(),
    /** A new AI draft, waiting for "use" or "decline" */
    proposal: z.object(TextSchema).nullable(),
  })
  .openapi('EmissionsSummaryPage')

const page = { description: 'The summary', content: { 'application/json': { schema: PageSchema } } }
const errors = {
  400: errorResponse('Invalid request'),
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed'),
  404: errorResponse('No summary for this year'),
  409: errorResponse('Not possible right now, or someone else changed the summary'),
  429: errorResponse('Too many AI requests'),
  502: errorResponse("The AI couldn't answer, or its draft couldn't be used"),
}
const json = <T extends z.ZodType>(schema: T) => ({ body: { content: { 'application/json': { schema } } } })
const version = z.number().int().min(1)
const tags = ['Emissions summaries']

const getRoute = createRoute({
  method: 'get',
  path: BASE,
  tags,
  summary: "A year's written emissions summary",
  request: { params: yearParam },
  responses: { 200: page, 400: errors[400], 401: errors[401], 403: errors[403] },
})

const previewRoute = createRoute({
  method: 'get',
  path: `${BASE}/preview`,
  tags,
  summary: 'Exactly which facts an AI draft would be written from (Admin, Manager)',
  request: { params: yearParam, query: z.object({ language: z.enum(SUMMARY_LANGUAGES) }) },
  responses: {
    200: {
      description: 'The facts; empty without verified entries',
      content: { 'application/json': { schema: z.object({ facts: z.array(FactSchema) }) } },
    },
    400: errors[400],
    401: errors[401],
    403: errors[403],
  },
})

const draftRoute = createRoute({
  method: 'post',
  path: `${BASE}/draft`,
  tags,
  summary: 'Write a draft with AI, or change the text with AI (Admin, Manager)',
  description: "The first draft becomes the text. Later ones wait for /draft/use or /draft/decline.",
  request: {
    params: yearParam,
    ...json(
      z
        .object({
          language: z.enum(SUMMARY_LANGUAGES),
          /** Change the current text (in its own language) like this, e.g. "make it shorter" */
          request: z.string().trim().min(1).max(SUMMARY_LIMITS.requestLength).optional(),
        })
        .strict(),
    ),
  },
  responses: { 200: page, ...errors },
})

const changeRoute = (path: string, summary: string) =>
  createRoute({
    method: 'post',
    path: `${BASE}${path}`,
    tags,
    summary,
    request: { params: yearParam, ...json(z.object({ version }).strict()) },
    responses: { 200: page, ...errors },
  })
const useRoute = changeRoute('/draft/use', 'Replace the text with the waiting draft (Admin, Manager)')
const declineRoute = changeRoute('/draft/decline', 'Keep the text and drop the waiting draft (Admin, Manager)')
const figuresRoute = changeRoute('/figures', "Fill in the year's current figures (Admin, Manager)")

const editRoute = createRoute({
  method: 'put',
  path: BASE,
  tags,
  summary: 'Edit the text (Admin, Manager)',
  request: {
    params: yearParam,
    ...json(
      z
        .object({
          version,
          paragraphs: z
            .array(
              z
                .object({
                  text: z.string().trim().min(1).max(SUMMARY_LIMITS.paragraphLength),
                  sources: z.array(z.string().max(20)).max(50),
                })
                .strict(),
            )
            .min(1)
            .max(SUMMARY_LIMITS.paragraphs),
        })
        .strict(),
    ),
  },
  responses: { 200: page, ...errors },
})

const approveRoute = createRoute({
  method: 'post',
  path: `${BASE}/approve`,
  tags,
  summary: 'Approve the text, with every highlighted point checked (Admin, Manager)',
  request: {
    params: yearParam,
    ...json(z.object({ version, confirmed: z.array(z.string().max(100)).max(1_000) }).strict()),
  },
  responses: { 200: page, ...errors },
})

const historyRoute = createRoute({
  method: 'get',
  path: `${BASE}/history`,
  tags,
  summary: 'Who drafted, edited and approved it (Admin, Manager)',
  request: { params: yearParam, query: z.object({ cursor: z.string().max(200).optional() }) },
  responses: {
    200: {
      description: 'Newest first, 20 per page',
      content: {
        'application/json': {
          schema: z.object({
            items: z.array(
              z.object({
                id: z.string(),
                action: z.string(),
                details: z.record(z.string(), z.unknown()),
                createdAt: z.string(),
                actor: z.string().nullable(),
              }),
            ),
            nextCursor: z.string().nullable(),
          }),
        },
      },
    },
    400: errors[400],
    401: errors[401],
    403: errors[403],
  },
})

export function summaryRoutes({ db, auth, ai }: { db: Database; auth: Auth; ai: AiConfig }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  const canChange = (c: Context<{ Variables: CompanyVariables }>) => can(c.var.company.role, 'reports', 'update')

  app.use(
    '/v1/emissions-summaries/*',
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json<ApiError>({ error: { code: 'too_large', message: 'This request is too large.' } }, 413),
    }),
    requireSession(auth),
    requireCompany(db),
    async (c, next) => {
      const year = Number(c.req.path.split('/emissions-summaries/')[1]?.split('/')[0])
      if (year > currentYear()) return c.json(invalid("A summary can't be for a future year."), 400)
      // Members can only read the summary itself
      const readsSummary = c.req.method === 'GET' && /\/emissions-summaries\/\d+$/.test(c.req.path)
      if (!readsSummary && !canChange(c)) return c.json(forbidden, 403)
      await next()
    },
  )

  type Ctx = Context<{ Variables: CompanyVariables }>

  async function readPage(c: Ctx, year: number) {
    const full = canChange(c)
    const companyId = c.var.company.id
    const [view, aiProvider] = await Promise.all([
      readSummary(db, companyId, year, { full }),
      full ? activeProvider(db, ai, companyId) : null,
    ])
    return { ...view, aiProvider }
  }

  const problem = ({ refused: { status, ...error } }: Refused) => ({ status, body: { error } })
  const who = (c: Ctx, year: number) => ({ companyId: c.var.company.id, userId: c.var.user.id, year })

  app.openapi(getRoute, async (c) => c.json(await readPage(c, c.req.valid('param').year), 200))

  app.openapi(previewRoute, async (c) => {
    const { year } = c.req.valid('param')
    const facts = await previewFacts(db, c.var.company.id, year, c.req.valid('query').language)
    return c.json({ facts: facts ?? [] }, 200)
  })

  app.openapi(draftRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await draftSummary({ db, ai }, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(useRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await acceptProposal(db, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(declineRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await declineProposal(db, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(editRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await editSummary(db, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(figuresRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await updateFigures(db, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(approveRoute, async (c) => {
    const { year } = c.req.valid('param')
    const result = await approveSummary(db, { ...who(c, year), ...c.req.valid('json') })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json(await readPage(c, year), 200)
  })

  app.openapi(historyRoute, async (c) => {
    const history = await summaryHistory(db, c.var.company.id, c.req.valid('param').year, c.req.valid('query').cursor)
    return history ? c.json(history, 200) : c.json(invalid('This page link is not valid.'), 400)
  })

  return app
}
