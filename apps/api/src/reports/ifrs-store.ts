import { alias, and, asc, eq, sql, type Database } from '@hub/db'
import { companySettings, ifrsReportEdits, ifrsReports, ifrsSections, members, users } from '@hub/db/schema'
import {
  IFRS_LIST_VERSION,
  IFRS_SECTIONS,
  approvalProblem,
  askedKeys,
  availableReliefs,
  financialYear,
  reportSections,
  startedFinancialYears,
  type IfrsAnswers,
  type IfrsRelief,
  type IfrsReliefUse,
  type IfrsReportType,
  type IfrsSetup,
  type NsrfGroup,
} from '@hub/shared/ifrs'
import { can, isRole } from '@hub/shared/permissions'
import type { Fact } from '../ai/draft'
import { draftViews, reportEmissionFacts } from './ifrs-ai'
import { changedFigures, figuresOf, readIfrsFigures } from './ifrs-figures'
import { recordEdit, textArray, type Transaction } from './report-history'

/*
  IFRS S1 and S2 reports in the database (routes/ifrs.ts is the HTTP side).
  Every function takes the ACTIVE company's id and only ever touches that
  company's reports.

  Rules kept here:
  - a report is for a financial year that has started, at most
    IFRS_LIMITS.yearsBack years back; its dates are fixed when it's created
  - reliefs: only the ones availableReliefs() allows for the report's settings
  - any change of a section's content (answers, text, or settings that change
    its questions) raises its version and, if it was approved, sets needs_check
  - approving needs the version the person saw and a complete, written section
  - the section text is saved only on top of the text_version it was based on
*/

type Person = { id: string; name: string } | null

const person = (id: string | null, name: string | null): Person => (id ? { id, name: name ?? '' } : null)

/** Today as YYYY-MM-DD where it's already latest (UTC+14), so a year that has started anywhere can be chosen */
export const reportingToday = () => new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10)

export const isSection = (id: string) => IFRS_SECTIONS.some((section) => section.id === id)
const inReport = (type: IfrsReportType, sectionId: string) => reportSections(type).some((section) => section.id === sectionId)

/** The reliefs problem, or null: each one available for these settings, used once, with a reason */
export function reliefProblem(setup: IfrsSetup, periodStart: string): string | null {
  const allowed = availableReliefs({ ...setup, periodStartYear: Number(periodStart.slice(0, 4)) })
  const seen = new Set<IfrsRelief>()
  for (const { relief } of setup.reliefs) {
    if (seen.has(relief)) return 'Each relief can be used once.'
    seen.add(relief)
    if (!allowed.includes(relief)) {
      return setup.type === 'starter'
        ? 'A Starter report uses no reliefs.'
        : 'One of the reliefs isn’t available for this report (its group, financial year or first report).'
    }
  }
  return null
}

/* ---------- People who can work on reports ---------- */

/** The company's Admins and Managers (Members can't see reports), by name */
export async function reportPeople(db: Database | Transaction, companyId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, role: members.role })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, companyId))
    .orderBy(asc(users.name), asc(users.id))
  return rows
    .filter((row) => can(isRole(row.role) ? row.role : 'member', 'reports', 'update'))
    .map(({ id, name }) => ({ id, name }))
}

/* ---------- List, create, delete ---------- */

export async function listReports(db: Database, companyId: string) {
  // One report per financial year, so this list stays short (no paging needed)
  const [rows, [settings]] = await Promise.all([
    db
      .select({
        year: ifrsReports.year,
        periodStart: ifrsReports.periodStart,
        periodEnd: ifrsReports.periodEnd,
        type: ifrsReports.type,
        updatedAt: ifrsReports.updatedAt,
        editorId: users.id,
        editorName: users.name,
        approved: sql<string[]>`array(
          select s.section_id from ${ifrsSections} s
           where s.report_id = ${ifrsReports.id} and s.approved_at is not null and not s.needs_check)`,
      })
      .from(ifrsReports)
      .leftJoin(users, eq(users.id, ifrsReports.updatedBy))
      .where(eq(ifrsReports.organizationId, companyId))
      .orderBy(sql`${ifrsReports.year} desc`),
    db
      .select({ month: companySettings.financialYearEndMonth })
      .from(companySettings)
      .where(eq(companySettings.organizationId, companyId)),
  ])
  return {
    financialYearEndMonth: settings?.month ?? null,
    items: rows.map((row) => {
      const type = row.type as IfrsReportType
      const sections = reportSections(type).map((section) => section.id)
      return {
        year: row.year,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        type,
        sections: { approved: sections.filter((id) => row.approved.includes(id)).length, total: sections.length },
        updatedAt: row.updatedAt.toISOString(),
        updatedBy: person(row.editorId, row.editorName),
      }
    }),
  }
}

type CreateInput = IfrsSetup & { year: number; financialYearEndMonth?: number; userId: string }
type CreateResult = { ok: true } | { error: 'invalid'; message: string } | { error: 'exists' | 'settings_changed' }

export async function createReport(db: Database, companyId: string, input: CreateInput): Promise<CreateResult> {
  const [settings] = await db
    .select({ month: companySettings.financialYearEndMonth })
    .from(companySettings)
    .where(eq(companySettings.organizationId, companyId))
  const stored = settings?.month ?? null
  if (stored !== null && input.financialYearEndMonth !== undefined && input.financialYearEndMonth !== stored) {
    return { error: 'invalid', message: 'Your financial year end is set in Company settings; change it there.' }
  }
  const month = stored ?? input.financialYearEndMonth
  if (month === undefined) return { error: 'invalid', message: 'Choose the month your financial year ends in.' }
  if (!startedFinancialYears(month, reportingToday()).includes(input.year)) {
    return { error: 'invalid', message: 'Choose a financial year that has started, at most five years back.' }
  }
  const period = financialYear(input.year, month)
  const problem = reliefProblem(input, period.start)
  if (problem) return { error: 'invalid', message: problem }

  return db.transaction(async (tx): Promise<CreateResult> => {
    if (stored === null) {
      // The first report sets the company's year end; someone else may have just set another one
      const [saved] = await tx
        .insert(companySettings)
        .values({ organizationId: companyId, financialYearEndMonth: month })
        .onConflictDoUpdate({
          target: companySettings.organizationId,
          set: { financialYearEndMonth: sql`coalesce(${companySettings.financialYearEndMonth}, excluded.financial_year_end_month)` },
        })
        .returning({ month: companySettings.financialYearEndMonth })
      if (saved?.month !== month) return { error: 'settings_changed' }
    }
    const [report] = await tx
      .insert(ifrsReports)
      .values({
        organizationId: companyId,
        year: input.year,
        periodStart: period.start,
        periodEnd: period.end,
        type: input.type,
        nsrfGroup: input.nsrfGroup,
        firstReport: input.firstReport,
        reliefs: input.reliefs,
        listVersion: IFRS_LIST_VERSION,
        createdBy: input.userId,
        updatedBy: input.userId,
      })
      .onConflictDoNothing()
      .returning({ id: ifrsReports.id })
    if (!report) return { error: 'exists' }
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: input.userId, changed: ['created'] })
    return { ok: true }
  })
}

export async function deleteReport(db: Database, companyId: string, year: number) {
  const deleted = await db
    .delete(ifrsReports)
    .where(and(eq(ifrsReports.organizationId, companyId), eq(ifrsReports.year, year)))
    .returning({ id: ifrsReports.id })
  return deleted.length > 0
}

/* ---------- One report ---------- */

const assignee = alias(users, 'assignee')
const approver = alias(users, 'approver')
const editor = alias(users, 'editor')

export async function readReport(db: Database, companyId: string, year: number) {
  const [report] = await db
    .select({
      id: ifrsReports.id,
      year: ifrsReports.year,
      periodStart: ifrsReports.periodStart,
      periodEnd: ifrsReports.periodEnd,
      type: ifrsReports.type,
      nsrfGroup: ifrsReports.nsrfGroup,
      firstReport: ifrsReports.firstReport,
      reliefs: ifrsReports.reliefs,
      listVersion: ifrsReports.listVersion,
      answers: ifrsReports.answers,
      updatedAt: ifrsReports.updatedAt,
      editorId: users.id,
      editorName: users.name,
    })
    .from(ifrsReports)
    .leftJoin(users, eq(users.id, ifrsReports.updatedBy))
    .where(and(eq(ifrsReports.organizationId, companyId), eq(ifrsReports.year, year)))
  if (!report) return null

  const [sections, people] = await Promise.all([
    db
      .select({
        id: ifrsSections.sectionId,
        text: ifrsSections.text,
        textVersion: ifrsSections.textVersion,
        version: ifrsSections.version,
        assigneeId: assignee.id,
        assigneeName: assignee.name,
        approvedAt: ifrsSections.approvedAt,
        approverId: approver.id,
        approverName: approver.name,
        needsCheck: ifrsSections.needsCheck,
        aiDraft: ifrsSections.aiDraft,
        figures: ifrsSections.figures,
        updatedAt: ifrsSections.updatedAt,
        editorId: editor.id,
        editorName: editor.name,
      })
      .from(ifrsSections)
      .leftJoin(assignee, eq(assignee.id, ifrsSections.assigneeId))
      .leftJoin(approver, eq(approver.id, ifrsSections.approvedBy))
      .leftJoin(editor, eq(editor.id, ifrsSections.updatedBy))
      .where(eq(ifrsSections.reportId, report.id)),
    reportPeople(db, companyId),
  ])
  const canWork = new Set(people.map((one) => one.id))
  const known = sections.filter((section) => isSection(section.id))
  const [figures, drafts] = await Promise.all([
    readIfrsFigures(db, companyId, { start: report.periodStart, end: report.periodEnd }),
    draftViews(db, known.map((section) => section.aiDraft)),
  ])
  const reliefs = report.reliefs as IfrsReliefUse[]
  const emissionFacts = reportEmissionFacts({ reliefs, firstReport: report.firstReport }, figures)
  const nowFigures = figuresOf(emissionFacts)

  return {
    year: report.year,
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
    type: report.type as IfrsReportType,
    nsrfGroup: report.nsrfGroup as NsrfGroup,
    firstReport: report.firstReport,
    reliefs,
    listVersion: report.listVersion,
    answers: report.answers as IfrsAnswers,
    sections: known.map((section, index) => {
      // Figures the text was checked against that are different now (the company's entries changed)
      const figuresChanged = section.figures ? changedFigures(section.figures, nowFigures) : []
      return {
        id: section.id,
        text: section.text,
        textVersion: section.textVersion,
        version: section.version,
        // Someone who left the company (or became a Member) no longer owns the section
        assignee: section.assigneeId && canWork.has(section.assigneeId) ? person(section.assigneeId, section.assigneeName) : null,
        approvedAt: section.approvedAt?.toISOString() ?? null,
        approvedBy: person(section.approverId, section.approverName),
        needsCheck: section.needsCheck || (section.approvedAt !== null && figuresChanged.length > 0),
        figuresChanged,
        aiDraft: drafts[index]!,
        updatedAt: section.updatedAt.toISOString(),
        updatedBy: person(section.editorId, section.editorName),
      }
    }),
    /** The greenhouse gas section's figures for the financial year (verified entries) */
    figures: { facts: emissionFacts, verified: figures.counts.verified, pending: figures.counts.pending },
    people,
    updatedAt: report.updatedAt.toISOString(),
    updatedBy: person(report.editorId, report.editorName),
  }
}

/** The report row, locked until the transaction ends (changes to one report run one at a time) */
async function lockReport(tx: Transaction, companyId: string, year: number) {
  const [report] = await tx
    .select({
      id: ifrsReports.id,
      type: ifrsReports.type,
      nsrfGroup: ifrsReports.nsrfGroup,
      firstReport: ifrsReports.firstReport,
      reliefs: ifrsReports.reliefs,
      answers: ifrsReports.answers,
      periodStart: ifrsReports.periodStart,
    })
    .from(ifrsReports)
    .where(and(eq(ifrsReports.organizationId, companyId), eq(ifrsReports.year, year)))
    .for('update')
  return report
    ? {
        ...report,
        type: report.type as IfrsReportType,
        nsrfGroup: report.nsrfGroup as NsrfGroup,
        reliefs: report.reliefs as IfrsReliefUse[],
        answers: report.answers as IfrsAnswers,
      }
    : null
}

/** "Edited by ... just now" on the report */
async function touchReport(tx: Transaction, reportId: string, userId: string) {
  const [row] = await tx
    .update(ifrsReports)
    .set({ updatedAt: sql`now()`, updatedBy: userId })
    .where(eq(ifrsReports.id, reportId))
    .returning({ updatedAt: ifrsReports.updatedAt })
  return row!.updatedAt.toISOString()
}

/** The content of these sections changed: version up, and approved ones need checking again */
async function contentChanged(tx: Transaction, reportId: string, sectionIds: string[], userId: string) {
  if (sectionIds.length === 0) return []
  const { rows } = await tx.execute<{ section_id: string; version: number; needs_check: boolean }>(sql`
    insert into ${ifrsSections} (report_id, section_id, version, updated_by)
    select ${reportId}, id, 1, ${userId} from jsonb_array_elements_text(${JSON.stringify(sectionIds)}::jsonb) as id
    on conflict (report_id, section_id) do update set
      version = ${ifrsSections}.version + 1,
      needs_check = ${ifrsSections}.approved_at is not null,
      updated_at = now(),
      updated_by = excluded.updated_by
    returning section_id, version, needs_check
  `)
  return rows.map((row) => ({ id: row.section_id, version: row.version, needsCheck: row.needs_check }))
}

type Changed<T> = { ok: true; updatedAt: string } & T

export async function saveAnswers(
  db: Database,
  companyId: string,
  { year, userId, set, remove }: { year: number; userId: string; set: IfrsAnswers; remove: string[] },
): Promise<Changed<{ sections: { id: string; version: number; needsCheck: boolean }[] }> | null> {
  const sectionIds = [...new Set([...Object.keys(set), ...remove].map((key) => key.split('.')[0]!))].sort()
  return db.transaction(async (tx) => {
    const [report] = await tx
      .update(ifrsReports)
      .set({
        answers: sql`(${ifrsReports.answers} - ${textArray(remove)}) || ${JSON.stringify(set)}::jsonb`,
        updatedAt: sql`now()`,
        updatedBy: userId,
      })
      .where(and(eq(ifrsReports.organizationId, companyId), eq(ifrsReports.year, year)))
      .returning({ id: ifrsReports.id, updatedAt: ifrsReports.updatedAt })
    if (!report) return null
    const sections = await contentChanged(tx, report.id, sectionIds, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: sectionIds })
    return { ok: true as const, updatedAt: report.updatedAt.toISOString(), sections }
  })
}

type SectionError =
  | { error: 'not_found' }
  | { error: 'not_in_report' }
  | { error: 'invalid'; message: string }
  | { error: 'changed'; current: { text: string; textVersion: number; version: number } }

export async function saveText(
  db: Database,
  companyId: string,
  { year, sectionId, text, textVersion, userId }: { year: number; sectionId: string; text: string; textVersion: number; userId: string },
): Promise<Changed<{ textVersion: number; version: number; needsCheck: boolean }> | SectionError> {
  return db.transaction(async (tx) => {
    const report = await lockReport(tx, companyId, year)
    if (!report) return { error: 'not_found' as const }
    if (!inReport(report.type, sectionId)) return { error: 'not_in_report' as const }
    // Only on top of the text this person started from; otherwise they'd overwrite someone else's writing
    const { rows } = await tx.execute<{ text_version: number; version: number; needs_check: boolean }>(sql`
      insert into ${ifrsSections} (report_id, section_id, text, text_version, version, updated_by)
      values (${report.id}, ${sectionId}, ${text}, 1, 1, ${userId})
      on conflict (report_id, section_id) do update set
        text = excluded.text,
        text_version = ${ifrsSections}.text_version + 1,
        version = ${ifrsSections}.version + 1,
        needs_check = ${ifrsSections}.approved_at is not null,
        updated_at = now(),
        updated_by = excluded.updated_by
      where ${ifrsSections}.text_version = ${textVersion}
      returning text_version, version, needs_check
    `)
    const saved = rows[0]
    if (!saved) {
      const [current] = await tx
        .select({ text: ifrsSections.text, textVersion: ifrsSections.textVersion, version: ifrsSections.version })
        .from(ifrsSections)
        .where(and(eq(ifrsSections.reportId, report.id), eq(ifrsSections.sectionId, sectionId)))
      return { error: 'changed' as const, current: current! }
    }
    const updatedAt = await touchReport(tx, report.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: [`${sectionId}:text`] })
    return { ok: true as const, updatedAt, textVersion: saved.text_version, version: saved.version, needsCheck: saved.needs_check }
  })
}

export async function assignSection(
  db: Database,
  companyId: string,
  { year, sectionId, assigneeId, userId }: { year: number; sectionId: string; assigneeId: string | null; userId: string },
): Promise<Changed<{ assignee: Person }> | SectionError> {
  return db.transaction(async (tx) => {
    const report = await lockReport(tx, companyId, year)
    if (!report) return { error: 'not_found' as const }
    if (!inReport(report.type, sectionId)) return { error: 'not_in_report' as const }
    let chosen: Person = null
    if (assigneeId) {
      chosen = (await reportPeople(tx, companyId)).find((one) => one.id === assigneeId) ?? null
      if (!chosen) return { error: 'invalid' as const, message: 'Choose an Admin or Manager of this company.' }
    }
    await tx
      .insert(ifrsSections)
      .values({ reportId: report.id, sectionId, assigneeId, updatedBy: userId })
      .onConflictDoUpdate({ target: [ifrsSections.reportId, ifrsSections.sectionId], set: { assigneeId } })
    const updatedAt = await touchReport(tx, report.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: [`${sectionId}:assigned`] })
    return { ok: true as const, updatedAt, assignee: chosen }
  })
}

/**
 * @param figures the greenhouse gas section's current figures (currentFigures
 * in ifrs-ai.ts): approving that section records them, so a later change of
 * the company's figures sends it back for checking
 */
export async function approveSection(
  db: Database,
  companyId: string,
  {
    year,
    sectionId,
    version,
    userId,
    figures,
  }: { year: number; sectionId: string; version: number; userId: string; figures: Fact[] | null },
): Promise<Changed<{ approvedAt: string; version: number }> | SectionError> {
  return db.transaction(async (tx) => {
    const report = await lockReport(tx, companyId, year)
    if (!report) return { error: 'not_found' as const }
    const section = IFRS_SECTIONS.find((one) => one.id === sectionId)
    if (!section || !inReport(report.type, sectionId)) return { error: 'not_in_report' as const }
    const [row] = await tx
      .select({
        text: ifrsSections.text,
        textVersion: ifrsSections.textVersion,
        version: ifrsSections.version,
        approvedAt: ifrsSections.approvedAt,
        needsCheck: ifrsSections.needsCheck,
        aiDraft: ifrsSections.aiDraft,
        figures: ifrsSections.figures,
      })
      .from(ifrsSections)
      .where(and(eq(ifrsSections.reportId, report.id), eq(ifrsSections.sectionId, sectionId)))
    const current = row ?? { text: '', textVersion: 0, version: 0, approvedAt: null, needsCheck: false, aiDraft: null, figures: null }
    // As readReport shows it: an approval whose figures have changed since needs checking again
    const figuresChanged = Boolean(current.figures && figures && changedFigures(current.figures, figures).length > 0)
    // Approve only what this person has seen
    if (current.version !== version) {
      return { error: 'changed' as const, current: { text: current.text, textVersion: current.textVersion, version: current.version } }
    }
    const problem = approvalProblem(
      section,
      { setup: report, answers: report.answers },
      {
        text: current.text,
        approvedAt: current.approvedAt?.toISOString() ?? null,
        needsCheck: current.needsCheck || (current.approvedAt !== null && figuresChanged),
      },
    )
    if (problem) return { error: 'invalid' as const, message: problem }
    if (current.aiDraft?.waiting) return { error: 'invalid' as const, message: 'Use the new AI draft or keep your text first.' }
    const [approved] = await tx
      .update(ifrsSections)
      .set({
        approvedAt: sql`now()`,
        approvedBy: userId,
        needsCheck: false,
        ...(sectionId === 'emissions' && figures ? { figures } : {}),
      })
      .where(and(eq(ifrsSections.reportId, report.id), eq(ifrsSections.sectionId, sectionId)))
      .returning({ approvedAt: ifrsSections.approvedAt, version: ifrsSections.version })
    const updatedAt = await touchReport(tx, report.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: [`${sectionId}:approved`] })
    return { ok: true as const, updatedAt, approvedAt: approved!.approvedAt!.toISOString(), version: approved!.version }
  })
}

export async function changeSettings(
  db: Database,
  companyId: string,
  { year, userId, changes }: { year: number; userId: string; changes: Partial<IfrsSetup> },
): Promise<Changed<{ checkAgain: string[] }> | SectionError> {
  return db.transaction(async (tx) => {
    const report = await lockReport(tx, companyId, year)
    if (!report) return { error: 'not_found' as const }
    const setup: IfrsSetup = {
      type: changes.type ?? report.type,
      nsrfGroup: changes.nsrfGroup ?? report.nsrfGroup,
      firstReport: changes.firstReport ?? report.firstReport,
      reliefs: changes.reliefs ?? report.reliefs,
    }
    const problem = reliefProblem(setup, report.periodStart)
    if (problem) return { error: 'invalid' as const, message: problem }

    // Sections whose questions change (a relief taking some away, the report type) have to be checked again
    const before = askedKeys(report.type, report.reliefs, report.answers)
    const after = askedKeys(setup.type, setup.reliefs, report.answers)
    const changedSections = [...before.keys()].filter((id) => before.get(id) !== after.get(id))

    await tx.update(ifrsReports).set({ ...setup }).where(eq(ifrsReports.id, report.id))
    let checkAgain: string[] = []
    if (changedSections.length > 0) {
      const { rows } = await tx.execute<{ section_id: string; needs_check: boolean }>(sql`
        update ${ifrsSections} set
          version = version + 1,
          needs_check = approved_at is not null
        where report_id = ${report.id} and section_id = any(${textArray(changedSections)})
        returning section_id, needs_check
      `)
      checkAgain = rows.filter((row) => row.needs_check).map((row) => row.section_id)
    }
    const updatedAt = await touchReport(tx, report.id, userId)
    await recordEdit(tx, ifrsReportEdits, { reportId: report.id, actorId: userId, changed: ['settings'] })
    return { ok: true as const, updatedAt, checkAgain: checkAgain.sort() }
  })
}
