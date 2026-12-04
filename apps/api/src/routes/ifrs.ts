import { createRoute, z } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import type { Database } from '@hub/db'
import { ifrsReportEdits, ifrsReports } from '@hub/db/schema'
import {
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
import { listEdits } from '../reports/report-history'
import { createRouter, errorResponse, forbidden } from './common'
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
    GET    /api/v1/reports/ifrs/{year}/history                    who changed what and when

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

const notFound = { error: { code: 'not_found', message: 'There is no report for that financial year.' } }
const notInReport = invalid('That section isn’t part of this report.')
const changed = (current: { text: string; textVersion: number; version: number }) => ({
  error: { code: 'section_changed' as const, message: 'Someone else changed this section meanwhile.' },
  current,
})

export function ifrsRoutes({ db, auth }: { db: Database; auth: Auth }) {
  const app = createRouter<{ Variables: CompanyVariables }>()
  // Members can't see reports at all
  const reportsOnly = createMiddleware<{ Variables: CompanyVariables }>(async (c, next) => {
    if (!can(c.var.company.role, 'reports', 'update')) return c.json(forbidden, 403)
    await next()
  })
  // "/*" covers the list itself too
  app.use(`${BASE}/*`, requireSession(auth), requireCompany(db), reportsOnly)

  const me = (c: { var: CompanyVariables }) => ({ id: c.var.user.id, name: c.var.user.name })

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
    const report = await readReport(db, c.var.company.id, c.req.valid('param').year)
    if (!report) return c.json(notFound, 404)
    return c.json(report, 200)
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
    })
    if ('ok' in result) {
      return c.json({ updatedAt: result.updatedAt, updatedBy: me(c), approvedAt: result.approvedAt, version: result.version }, 200)
    }
    if (result.error === 'not_found') return c.json(notFound, 404)
    if (result.error === 'changed') return c.json(changed(result.current), 409)
    return c.json(result.error === 'invalid' ? invalid(result.message) : notInReport, 400)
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

