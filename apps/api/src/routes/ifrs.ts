import { createRoute, z } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import type { Database } from '@hub/db'
import { ifrsReportEdits, ifrsReports } from '@hub/db/schema'
import { AI_PROVIDERS } from '@hub/shared/ai'
import {
  IFRS_AI_LIMITS,
  IFRS_LIMITS,
  IFRS_QUESTIONS,
  IFRS_RELIEFS,
  IFRS_REPORT_TYPES,
  NSRF_GROUPS,
  isStorableText,
  parseIfrsAnswer,
  type IfrsAnswers,
} from '@hub/shared/ifrs'
import { can } from '@hub/shared/permissions'
import type { AiConfig } from '../ai/config'
import { activeProvider } from '../ai/settings'
import type { Auth } from '../auth/auth'
import { requireCompany, type CompanyVariables } from '../auth/require-company'
import { requireSession } from '../auth/require-session'
import {
  approveSection,
  assignSection,
  changeSettings,
  createReport,
  deleteReport,
  isSection,
  listReports,
  readReport,
  saveAnswers,
  saveText,
} from '../reports/ifrs-store'
import { currentFigures, declineDraft, draftSection, previewSectionFacts, useDraft, type Refused } from '../reports/ifrs-ai'
import { listEdits } from '../reports/report-history'
import { ErrorSchema, createRouter, errorResponse, forbidden } from './common'
import { PersonSchema, historyRoute, invalid, yearParam } from './report-common'

/*
  IFRS S1 and S2 reports of the active company, one per financial year
  ({year} = the year it ends in). Admins and Managers (reports:update);
  Members can't see them. Deleting a report: Admins only.

    GET    /api/v1/reports/ifrs                                   the company's reports + its financial year end
    POST   /api/v1/reports/ifrs                                   start one (empty: nothing is copied)
    GET    /api/v1/reports/ifrs/{year}                            settings, answers, sections, who can own a section
    DELETE /api/v1/reports/ifrs/{year}                            Admin
    PATCH  /api/v1/reports/ifrs/{year}/answers                    autosave: only the changed answers
    PATCH  /api/v1/reports/ifrs/{year}/settings                   type, NSRF group, first report, reliefs
    PUT    /api/v1/reports/ifrs/{year}/sections/{id}/text         the written text (on top of the version it was based on)
    PUT    /api/v1/reports/ifrs/{year}/sections/{id}/assignee     who works on it (anyone can set anyone, or nobody)
    POST   /api/v1/reports/ifrs/{year}/sections/{id}/approve      approve what the person saw
    POST   /api/v1/reports/ifrs/{year}/sections/{id}/draft        write it with AI, or change its text with AI
    POST   /api/v1/reports/ifrs/{year}/sections/{id}/draft/use    replace the text with the waiting AI draft
    POST   /api/v1/reports/ifrs/{year}/sections/{id}/draft/decline  keep the text (or hide the note about the AI draft)
    GET    /api/v1/reports/ifrs/{year}/sections/{id}/draft/preview  exactly which facts a draft would send
    GET    /api/v1/reports/ifrs/{year}/history                    who changed what and when

  The AI endpoints answer with the whole report (like GET); the drafting
  rules are in reports/ifrs-ai.ts.

  The questions and the rules about them are in @hub/shared/ifrs; the
  database side is reports/ifrs-store.ts.
*/

const BASE = '/v1/reports/ifrs'

const AnswerSchema = z
  .union([
    z.object({ value: z.union([z.string(), z.array(z.string()), z.number()]) }),
    z.object({ notApplicable: z.string() }),
  ])
  .openapi('IfrsAnswer')

const ReliefUseSchema = z.object({
  relief: z.enum(IFRS_RELIEFS),
  reason: z
    .string()
    .trim()
    .min(1, 'Give the reason for each relief')
    .max(IFRS_LIMITS.reasonLength)
    .refine(isStorableText, 'The reason contains characters that can’t be saved'),
})

const SetupSchema = z.object({
  type: z.enum(IFRS_REPORT_TYPES),
  nsrfGroup: z.enum(NSRF_GROUPS),
  firstReport: z.boolean(),
  reliefs: z.array(ReliefUseSchema).max(IFRS_RELIEFS.length),
})

const FactSchema = z.object({ id: z.string(), label: z.string(), kind: z.enum(['figure', 'text']), value: z.string() })

const AiDraftSchema = z
  .object({
    /** Figures as placeholders ({{F1}}), filled in from facts */
    paragraphs: z.array(z.object({ text: z.string(), sources: z.array(z.string()) })),
    /** What it was written from */
    facts: z.array(FactSchema),
    /** What the AI said the answers don't give */
    missing: z.array(z.string()),
    /** A change of the text ("Change with AI") */
    revision: z.boolean(),
    model: z.string(),
    draftedAt: z.string(),
    draftedBy: PersonSchema,
    /** Waiting for "use" or "decline"; false: it became the text */
    waiting: z.boolean(),
    /** Points to fix or check before using it (only while waiting); send the keys back with /draft/use */
    highlights: z.array(
      z.object({ key: z.string(), paragraph: z.number().int().nullable(), code: z.string(), detail: z.string() }),
    ),
  })
  .openapi('IfrsAiDraft')

const SectionSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    /** Send it back when saving the text */
    textVersion: z.number().int(),
    /** Send it back when approving */
    version: z.number().int(),
    assignee: PersonSchema,
    /** The last approval (kept when something changes afterwards: needsCheck) */
    approvedAt: z.string().nullable(),
    approvedBy: PersonSchema,
    needsCheck: z.boolean(),
    /** Greenhouse gas section: figures that changed since its text was written or approved */
    figuresChanged: z.array(z.string()),
    /** The latest AI draft: waiting, or the one the text came from */
    aiDraft: AiDraftSchema.nullable(),
    updatedAt: z.string(),
    updatedBy: PersonSchema,
  })
  .openapi('IfrsSection')

const ReportSchema = SetupSchema.extend({
  year: z.number().int(),
  periodStart: z.string(),
  periodEnd: z.string(),
  listVersion: z.string(),
  answers: z.record(z.string(), AnswerSchema),
  /** Only sections something happened in; the others are empty */
  sections: z.array(SectionSchema),
  /** Who can own a section: the company's Admins and Managers */
  people: z.array(z.object({ id: z.string(), name: z.string() })),
  /** The financial year's emissions from verified entries (Scope 2 location-based) */
  figures: z.object({ facts: z.array(FactSchema), verified: z.number().int(), pending: z.number().int() }),
  /** Who gets the data when someone drafts with AI; null: AI is off */
  aiProvider: z.enum(AI_PROVIDERS).nullable(),
  updatedAt: z.string(),
  updatedBy: PersonSchema,
}).openapi('IfrsReport')

const ListSchema = z
  .object({
    financialYearEndMonth: z.number().int().nullable(),
    items: z.array(
      z.object({
        year: z.number().int(),
        periodStart: z.string(),
        periodEnd: z.string(),
        type: z.enum(IFRS_REPORT_TYPES),
        sections: z.object({ approved: z.number().int(), total: z.number().int() }),
        updatedAt: z.string(),
        updatedBy: PersonSchema,
      }),
    ),
  })
  .openapi('IfrsReportList')

const sectionParams = yearParam.extend({
  sectionId: z
    .string()
    .max(60)
    .openapi({ param: { name: 'sectionId', in: 'path' }, example: 'governance' }),
})

const json = <T extends z.ZodType>(schema: T) => ({ content: { 'application/json': { schema } } })
const ok = <T extends z.ZodType>(description: string, schema: T) => ({ description, ...json(schema) })
const common = {
  401: errorResponse('Not signed in'),
  403: errorResponse('Not allowed (Members) or no active company'),
}

const SavedSchema = z.object({ updatedAt: z.string(), updatedBy: PersonSchema })
const ChangedSchema = z
  .object({
    error: z.object({ code: z.literal('section_changed'), message: z.string() }),
    current: z.object({ text: z.string(), textVersion: z.number().int(), version: z.number().int() }),
  })
  .openapi('IfrsSectionChanged')

const listRoute = createRoute({
  method: 'get',
  path: BASE,
  tags: ['Reports'],
  summary: "The company's IFRS reports (Admin, Manager)",
  responses: { 200: ok('Newest financial year first', ListSchema), ...common },
})

const createReportRoute = createRoute({
  method: 'post',
  path: BASE,
  tags: ['Reports'],
  summary: 'Start the IFRS report of a financial year (Admin, Manager)',
  request: {
    body: json(
      SetupSchema.extend({
        year: z.number().int().min(1990).max(2100),
        /** Needed (and saved for the company) only while the company has no financial year end yet */
        financialYearEndMonth: z.number().int().min(1).max(12).optional(),
      }),
    ),
  },
  responses: {
    201: ok('Started', z.object({ year: z.number().int() })),
    400: errorResponse('Invalid settings'),
    409: errorResponse('That financial year already has a report, or the year end was just set by someone else'),
    ...common,
  },
})

const getRoute = createRoute({
  method: 'get',
  path: `${BASE}/{year}`,
  tags: ['Reports'],
  summary: 'The IFRS report of a financial year (Admin, Manager)',
  request: { params: yearParam },
  responses: { 200: ok('The report', ReportSchema), 404: errorResponse('No report for that year'), ...common },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: `${BASE}/{year}`,
  tags: ['Reports'],
  summary: 'Delete the IFRS report of a financial year, with all its answers and texts (Admin)',
  request: { params: yearParam },
  responses: { 204: { description: 'Deleted' }, 404: errorResponse('No report for that year'), ...common },
})

const answersRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{year}/answers`,
  tags: ['Reports'],
  summary: 'Save answers (Admin, Manager)',
  request: {
    params: yearParam,
    body: json(
      z.object({
        /** "<section>.<question>" -> the answer; null removes it */
        answers: z
          .record(z.string(), z.union([AnswerSchema, z.null()]))
          .refine((answers) => Object.keys(answers).length > 0, 'Nothing to save'),
      }),
    ),
  },
  responses: {
    200: ok(
      'Saved',
      SavedSchema.extend({
        sections: z.array(z.object({ id: z.string(), version: z.number().int(), needsCheck: z.boolean() })),
      }),
    ),
    400: errorResponse('Invalid answer'),
    404: errorResponse('No report for that year'),
    ...common,
  },
})

const settingsRoute = createRoute({
  method: 'patch',
  path: `${BASE}/{year}/settings`,
  tags: ['Reports'],
  summary: 'Change the report type, NSRF group, first report or reliefs (Admin, Manager)',
  request: {
    params: yearParam,
    body: json(SetupSchema.partial().refine((changes) => Object.keys(changes).length > 0, 'Nothing to change')),
  },
  responses: {
    200: ok('Saved; the approved sections whose questions changed must be checked again', SavedSchema.extend({ checkAgain: z.array(z.string()) })),
    400: errorResponse('Invalid settings'),
    404: errorResponse('No report for that year'),
    ...common,
  },
})

const textRoute = createRoute({
  method: 'put',
  path: `${BASE}/{year}/sections/{sectionId}/text`,
  tags: ['Reports'],
  summary: "Save a section's text (Admin, Manager)",
  request: {
    params: sectionParams,
    body: json(
      z.object({
        text: z
          .string()
          .max(IFRS_LIMITS.sectionTextLength, `Use at most ${IFRS_LIMITS.sectionTextLength.toLocaleString('en-GB')} characters`)
          .refine(isStorableText, 'The text contains characters that can’t be saved'),
        /** The textVersion this text was based on */
        textVersion: z.number().int().min(0),
      }),
    ),
  },
  responses: {
    200: ok(
      'Saved',
      SavedSchema.extend({ textVersion: z.number().int(), version: z.number().int(), needsCheck: z.boolean() }),
    ),
    400: errorResponse('Invalid text, or the section is not in this report'),
    404: errorResponse('No report for that year'),
    409: ok('Someone else changed the text meanwhile', ChangedSchema),
    ...common,
  },
})

const assigneeRoute = createRoute({
  method: 'put',
  path: `${BASE}/{year}/sections/{sectionId}/assignee`,
  tags: ['Reports'],
  summary: 'Choose who works on a section, or nobody (Admin, Manager)',
  request: { params: sectionParams, body: json(z.object({ userId: z.string().uuid().nullable() })) },
  responses: {
    200: ok('Saved', SavedSchema.extend({ assignee: PersonSchema })),
    400: errorResponse('Not an Admin or Manager of this company, or the section is not in this report'),
    404: errorResponse('No report for that year'),
    ...common,
  },
})

const approveRoute = createRoute({
  method: 'post',
  path: `${BASE}/{year}/sections/{sectionId}/approve`,
  tags: ['Reports'],
  summary: 'Approve a section as it is now (Admin, Manager; their own work too)',
  request: { params: sectionParams, body: json(z.object({ version: z.number().int().min(0) })) },
  responses: {
    200: ok('Approved', SavedSchema.extend({ approvedAt: z.string(), version: z.number().int() })),
    400: errorResponse('Not complete or not written yet, already approved, or not in this report'),
    404: errorResponse('No report for that year'),
    409: ok('The section changed since the person saw it', ChangedSchema),
    ...common,
  },
})

const report = { description: 'The report, as GET returns it', content: { 'application/json': { schema: ReportSchema } } }
const aiErrors = {
  400: errorResponse('Invalid request, or the section is not in this report'),
  404: errorResponse('No report for that year'),
  409: errorResponse('AI is off, a draft is already waiting, nothing to draft yet, or a highlight not checked'),
  429: errorResponse('Too many AI requests, or the allowance is used up'),
  502: errorResponse("The AI couldn't answer, or its draft couldn't be used"),
  ...common,
}

const draftRoute = createRoute({
  method: 'post',
  path: `${BASE}/{year}/sections/{sectionId}/draft`,
  tags: ['Reports'],
  summary: "Write a section with AI, or change its text with AI (Admin, Manager)",
  description:
    'An empty section gets a draft without highlights as its text. Otherwise the draft waits for /draft/use or /draft/decline.',
  request: {
    params: sectionParams,
    body: json(
      z
        .object({
          /** Change the current text like this, e.g. "make it shorter" */
          request: z
            .string()
            .trim()
            .min(1)
            .max(IFRS_AI_LIMITS.requestLength, `Use at most ${IFRS_AI_LIMITS.requestLength} characters`)
            .refine(isStorableText, 'The request contains characters that can’t be sent')
            .optional(),
        })
        .strict(),
    ),
  },
  responses: { 200: report, ...aiErrors },
})

const useRoute = createRoute({
  method: 'post',
  path: `${BASE}/{year}/sections/{sectionId}/draft/use`,
  tags: ['Reports'],
  summary: 'Replace the text with the waiting AI draft (Admin, Manager)',
  request: {
    params: sectionParams,
    body: json(
      z
        .object({
          /** The textVersion the person saw */
          textVersion: z.number().int().min(0),
          /** Keys of the highlights the person checked: all of them */
          confirmed: z.array(z.string().max(100)).max(1_000),
        })
        .strict(),
    ),
  },
  responses: { 200: report, ...aiErrors, 409: ok('Someone changed the text meanwhile (with `current`), or something else stops it', z.union([ChangedSchema, ErrorSchema])) },
})

const declineRoute = createRoute({
  method: 'post',
  path: `${BASE}/{year}/sections/{sectionId}/draft/decline`,
  tags: ['Reports'],
  summary: 'Keep the text: drop the waiting AI draft, or hide the note about the one the text came from (Admin, Manager)',
  request: { params: sectionParams },
  responses: { 200: report, ...aiErrors },
})

const previewRoute = createRoute({
  method: 'get',
  path: `${BASE}/{year}/sections/{sectionId}/draft/preview`,
  tags: ['Reports'],
  summary: 'Exactly which facts an AI draft of the section would be written from (Admin, Manager)',
  request: { params: sectionParams },
  responses: {
    200: ok('The facts', z.object({ facts: z.array(FactSchema) })),
    400: errorResponse('The section is not in this report'),
    404: errorResponse('No report for that year'),
    ...common,
  },
})

const notFound = { error: { code: 'not_found', message: 'There is no report for that financial year.' } }
const notInReport = invalid('That section isn’t part of this report.')
const changed = (current: { text: string; textVersion: number; version: number }) => ({
  error: { code: 'section_changed' as const, message: 'Someone else changed this section meanwhile.' },
  current,
})

export function ifrsRoutes({ db, auth, ai }: { db: Database; auth: Auth; ai: AiConfig }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  // Members can't see reports at all
  const reportsOnly = createMiddleware<{ Variables: CompanyVariables }>(async (c, next) => {
    if (!can(c.var.company.role, 'reports', 'update')) return c.json(forbidden, 403)
    await next()
  })
  // "/*" covers the list itself too
  app.use(`${BASE}/*`, requireSession(auth), requireCompany(db), reportsOnly)

  const me = (c: { var: CompanyVariables }) => ({ id: c.var.user.id, name: c.var.user.name })

  /** The report as GET returns it, with who gets the data when someone drafts */
  async function readPage(companyId: string, year: number) {
    const [found, aiProvider] = await Promise.all([readReport(db, companyId, year), activeProvider(db, ai, companyId)])
    return found ? { ...found, aiProvider } : null
  }
  const problem = ({ refused: { status, ...error } }: Refused) => ({ status, body: { error } })

  app.openapi(listRoute, async (c) => c.json(await listReports(db, c.var.company.id), 200))

  app.openapi(createReportRoute, async (c) => {
    const body = c.req.valid('json')
    const result = await createReport(db, c.var.company.id, { ...body, userId: c.var.user.id })
    if ('ok' in result) return c.json({ year: body.year }, 201)
    if (result.error === 'invalid') return c.json(invalid(result.message), 400)
    if (result.error === 'exists') {
      return c.json({ error: { code: 'report_exists', message: 'That financial year already has a report.' } }, 409)
    }
    return c.json(
      { error: { code: 'settings_changed', message: 'Someone just set a different financial year end. Check it and try again.' } },
      409,
    )
  })

  app.openapi(getRoute, async (c) => {
    const found = await readPage(c.var.company.id, c.req.valid('param').year)
    if (!found) return c.json(notFound, 404)
    return c.json(found, 200)
  })

  app.openapi(deleteRoute, async (c) => {
    if (!can(c.var.company.role, 'organization', 'update')) return c.json(forbidden, 403)
    const deleted = await deleteReport(db, c.var.company.id, c.req.valid('param').year)
    return deleted ? c.body(null, 204) : c.json(notFound, 404)
  })

  app.openapi(answersRoute, async (c) => {
    const entries = Object.entries(c.req.valid('json').answers)
    if (entries.length > IFRS_LIMITS.changesPerSave) return c.json(invalid('Too many changes in one save.'), 400)
    // Every question must exist and every answer pass the same rules as the form
    const set: IfrsAnswers = {}
    const remove: string[] = []
    for (const [key, raw] of entries) {
      const found = IFRS_QUESTIONS.get(key)
      if (!found) return c.json(invalid(`Unknown question "${key}".`), 400)
      const parsed = parseIfrsAnswer(found.question, raw)
      if (!parsed.ok) return c.json(invalid(`${found.section.title}, "${found.question.label}": ${parsed.message}`), 400)
      if (parsed.answer === null) remove.push(key)
      else set[key] = parsed.answer
    }
    const saved = await saveAnswers(db, c.var.company.id, { year: c.req.valid('param').year, userId: c.var.user.id, set, remove })
    if (!saved) return c.json(notFound, 404)
    return c.json({ updatedAt: saved.updatedAt, updatedBy: me(c), sections: saved.sections }, 200)
  })

  app.openapi(settingsRoute, async (c) => {
    const result = await changeSettings(db, c.var.company.id, {
      year: c.req.valid('param').year,
      userId: c.var.user.id,
      changes: c.req.valid('json'),
    })
    if ('ok' in result) return c.json({ updatedAt: result.updatedAt, updatedBy: me(c), checkAgain: result.checkAgain }, 200)
    if (result.error === 'not_found') return c.json(notFound, 404)
    return c.json(result.error === 'invalid' ? invalid(result.message) : invalid('Invalid settings.'), 400)
  })

  app.openapi(textRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const { text, textVersion } = c.req.valid('json')
    const result = await saveText(db, c.var.company.id, { year, sectionId, text, textVersion, userId: c.var.user.id })
    if ('ok' in result) {
      const { updatedAt, textVersion: savedVersion, version, needsCheck } = result
      return c.json({ updatedAt, updatedBy: me(c), textVersion: savedVersion, version, needsCheck }, 200)
    }
    if (result.error === 'not_found') return c.json(notFound, 404)
    if (result.error === 'changed') return c.json(changed(result.current), 409)
    return c.json(result.error === 'invalid' ? invalid(result.message) : notInReport, 400)
  })

  app.openapi(assigneeRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const result = await assignSection(db, c.var.company.id, {
      year,
      sectionId,
      assigneeId: c.req.valid('json').userId,
      userId: c.var.user.id,
    })
    if ('ok' in result) return c.json({ updatedAt: result.updatedAt, updatedBy: me(c), assignee: result.assignee }, 200)
    if (result.error === 'not_found') return c.json(notFound, 404)
    return c.json(result.error === 'invalid' ? invalid(result.message) : notInReport, 400)
  })

  app.openapi(approveRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const result = await approveSection(db, c.var.company.id, {
      year,
      sectionId,
      version: c.req.valid('json').version,
      userId: c.var.user.id,
      // The greenhouse gas section's approval is of these figures: when they change, it's checked again
      figures: sectionId === 'emissions' ? await currentFigures(db, c.var.company.id, year) : null,
    })
    if ('ok' in result) {
      return c.json({ updatedAt: result.updatedAt, updatedBy: me(c), approvedAt: result.approvedAt, version: result.version }, 200)
    }
    if (result.error === 'not_found') return c.json(notFound, 404)
    if (result.error === 'changed') return c.json(changed(result.current), 409)
    return c.json(result.error === 'invalid' ? invalid(result.message) : notInReport, 400)
  })

  app.openapi(draftRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const result = await draftSection(
      { db, ai },
      { companyId: c.var.company.id, userId: c.var.user.id, year, sectionId, request: c.req.valid('json').request },
    )
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json((await readPage(c.var.company.id, year))!, 200)
  })

  app.openapi(useRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const result = await useDraft(db, { companyId: c.var.company.id, userId: c.var.user.id, year, sectionId, ...c.req.valid('json') })
    if ('changed' in result) return c.json(changed(result.changed), 409)
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json((await readPage(c.var.company.id, year))!, 200)
  })

  app.openapi(declineRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const result = await declineDraft(db, { companyId: c.var.company.id, userId: c.var.user.id, year, sectionId })
    if ('refused' in result) {
      const { status, body } = problem(result)
      return c.json(body, status)
    }
    return c.json((await readPage(c.var.company.id, year))!, 200)
  })

  app.openapi(previewRoute, async (c) => {
    const { year, sectionId } = c.req.valid('param')
    if (!isSection(sectionId)) return c.json(notInReport, 400)
    const facts = await previewSectionFacts(db, c.var.company.id, year, sectionId)
    // null: no report, or a section its type doesn't have
    if (!facts) return (await readReport(db, c.var.company.id, year)) ? c.json(notInReport, 400) : c.json(notFound, 404)
    return c.json({ facts }, 200)
  })

  app.openapi(historyRoute(BASE, 'IFRS report'), async (c) => {
    const page = await listEdits(
      db,
      { reports: ifrsReports, edits: ifrsReportEdits },
      { companyId: c.var.company.id, year: c.req.valid('param').year, cursor: c.req.valid('query').cursor },
    )
    return page ? c.json(page, 200) : c.json(invalid('Invalid cursor.'), 400)
  })

  return app
}

