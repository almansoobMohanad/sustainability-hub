/*
  Reduction initiatives: what a company plans to do to reach its targets
  (switch to solar, replace the diesel forklifts...). Shared by the API, which
  enforces the rules, and the app, which shows them in the forms.

  An initiative belongs to ONE scope and says how much it should save a year
  once it runs (t CO2e, typed in by people: an estimate, not a measurement).
  It counts toward every current target that covers its scope, from its start
  year on, unless it was cancelled.

  A target's plan (absolute targets only):
    business as usual = the base year's emissions, grown by the growth % people
                        type in, every year since the base year
    with your plan    = business as usual - what the initiatives save
    gap               = with your plan - the target, in the target year
  Whether the initiatives really save that much shows in the verified figures
  of the target itself, not here.

  Ids stored in the database (statuses) must never be renamed.
*/

import type { TargetScope } from './targets'

export const INITIATIVE_STATUSES = ['planned', 'in_progress', 'done', 'cancelled'] as const
export type InitiativeStatus = (typeof INITIATIVE_STATUSES)[number]

export const INITIATIVE_STATUS_LABELS: Record<InitiativeStatus, string> = {
  planned: 'Planned',
  in_progress: 'In progress',
  done: 'Done',
  cancelled: 'Cancelled',
}

/** What the people an initiative is assigned to may set (cancelling, and undoing it, is for Admins and Managers) */
export const ASSIGNEE_STATUSES: readonly InitiativeStatus[] = ['planned', 'in_progress', 'done']

export const INITIATIVE_LIMITS = {
  /** Initiatives a company keeps, cancelled ones included */
  perCompany: 200,
  assignees: 10,
  sources: 20,
  title: 120,
  description: 2_000,
  /** The note with a progress update */
  note: 500,
  /** t CO2e a year (a billion tonnes: far above any company, but catches typing slips like 1e12) */
  maxTonnesPerYear: 1e9,
  firstYear: 1990,
  lastYear: 2100,
} as const

/** Business-as-usual growth in % a year */
export const GROWTH_LIMITS = { min: -50, max: 100 } as const

export type InitiativeInput = {
  title: string
  description: string | null
  scope: TargetScope
  /** Expected saving once it runs, kg CO2e a year */
  kgPerYear: number
  /** The first calendar year it saves */
  startYear: number
  status: InitiativeStatus
  /** 0-100 */
  progress: number
  sourceIds: string[]
  assigneeIds: string[]
}

export type InitiativeProblem = { field: keyof InitiativeInput; message: string }

export const isInitiativeStatus = (value: unknown): value is InitiativeStatus =>
  (INITIATIVE_STATUSES as readonly unknown[]).includes(value)

/** The first problem with an initiative, as the form shows it, or null */
export function initiativeProblem(input: InitiativeInput): InitiativeProblem | null {
  const limits = INITIATIVE_LIMITS
  if (!input.title.trim()) return { field: 'title', message: 'Give the initiative a name.' }
  if (input.title.trim().length > limits.title) return { field: 'title', message: `Keep the name under ${limits.title} characters.` }
  if ((input.description?.length ?? 0) > limits.description) {
    return { field: 'description', message: `Keep the description under ${limits.description.toLocaleString('en-GB')} characters.` }
  }
  if (![1, 2, 3].includes(input.scope)) return { field: 'scope', message: 'Choose Scope 1, 2 or 3.' }
  if (!Number.isFinite(input.kgPerYear) || input.kgPerYear <= 0) {
    return { field: 'kgPerYear', message: 'Enter how much it should save a year, above 0.' }
  }
  if (input.kgPerYear > limits.maxTonnesPerYear * 1000) {
    return { field: 'kgPerYear', message: 'That is more than any company emits. Check the amount and its unit (tonnes).' }
  }
  if (!Number.isInteger(input.startYear) || input.startYear < limits.firstYear || input.startYear > limits.lastYear) {
    return { field: 'startYear', message: `Choose a year from ${limits.firstYear} to ${limits.lastYear}.` }
  }
  if (!isInitiativeStatus(input.status)) return { field: 'status', message: 'Choose a status.' }
  if (!Number.isInteger(input.progress) || input.progress < 0 || input.progress > 100) {
    return { field: 'progress', message: 'Progress is a whole number from 0 to 100%.' }
  }
  if (new Set(input.sourceIds).size !== input.sourceIds.length) return { field: 'sourceIds', message: 'A source is there twice.' }
  if (input.sourceIds.length > limits.sources) return { field: 'sourceIds', message: `Choose up to ${limits.sources} sources.` }
  if (new Set(input.assigneeIds).size !== input.assigneeIds.length) {
    return { field: 'assigneeIds', message: 'Someone is there twice.' }
  }
  if (input.assigneeIds.length > limits.assignees) {
    return { field: 'assigneeIds', message: `Assign up to ${limits.assignees} people.` }
  }
  return null
}

export function growthProblem(value: number | null) {
  if (value === null) return null
  if (!Number.isFinite(value) || value < GROWTH_LIMITS.min || value > GROWTH_LIMITS.max) {
    return `Growth runs from ${GROWTH_LIMITS.min}% to ${GROWTH_LIMITS.max}% a year.`
  }
  return null
}

/** Whether an initiative counts toward a target with these scopes */
export const countsToward = (initiative: { scope: number; status: InitiativeStatus }, scopes: readonly number[]) =>
  initiative.status !== 'cancelled' && scopes.includes(initiative.scope)

/** Business as usual in a year: the base year's emissions grown by `growthPercent` a year (null = no growth) */
export function businessAsUsual(baseKg: number, baseYear: number, growthPercent: number | null, year: number) {
  return baseKg * (1 + (growthPercent ?? 0) / 100) ** Math.max(0, year - baseYear)
}

export type PlanInitiative = { id: string; title: string; kgPerYear: number; startYear: number }

export type TargetPlan = {
  year: number
  baseKg: number
  /** Business as usual in the target year */
  bauKg: number
  /** bauKg - baseKg (negative when people expect the business to shrink) */
  growthKg: number
  /** What the initiatives that run by the target year save */
  reductionKg: number
  /** Business as usual minus the savings, never below 0 */
  planKg: number
  targetKg: number
  /** planKg - targetKg: above 0 = still short of the target by this much */
  gapKg: number
  reaches: boolean
  /** Initiatives running by the target year, largest saving first */
  counted: PlanInitiative[]
  /** Initiatives that only start after the target year (they don't help it) */
  later: PlanInitiative[]
}

/**
 * The plan of an absolute target in its target year. `initiatives` are the
 * ones that count toward it (see countsToward).
 */
export function targetPlan(
  target: { baseKg: number; baseYear: number; targetYear: number; reductionPercent: number },
  growthPercent: number | null,
  initiatives: readonly PlanInitiative[],
): TargetPlan {
  const year = target.targetYear
  const bauKg = businessAsUsual(target.baseKg, target.baseYear, growthPercent, year)
  const bySaving = [...initiatives].sort((a, b) => b.kgPerYear - a.kgPerYear || a.title.localeCompare(b.title))
  const counted = bySaving.filter((initiative) => initiative.startYear <= year)
  const later = bySaving.filter((initiative) => initiative.startYear > year)
  const reductionKg = counted.reduce((sum, initiative) => sum + initiative.kgPerYear, 0)
  const planKg = Math.max(0, bauKg - reductionKg)
  const targetKg = target.baseKg * (1 - target.reductionPercent / 100)
  // The same half a tenth of a percent of tolerance as the target's status
  const planPercent = ((target.baseKg - planKg) / target.baseKg) * 100
  return {
    year,
    baseKg: target.baseKg,
    bauKg,
    growthKg: bauKg - target.baseKg,
    reductionKg,
    planKg,
    targetKg,
    gapKg: planKg - targetKg,
    reaches: planPercent >= target.reductionPercent - 0.05,
    counted,
    later,
  }
}

/** The bars of a plan's waterfall, left to right */
export type WaterfallStep =
  | { kind: 'base'; label: string; value: number }
  | { kind: 'growth'; label: string; from: number; to: number }
  | { kind: 'initiative'; label: string; id: string; from: number; to: number }
  | { kind: 'others'; label: string; count: number; from: number; to: number }
  | { kind: 'plan'; label: string; value: number }

/** The largest initiatives get a bar each; the rest share one */
export const WATERFALL_INITIATIVES = 6

/**
 * Base year -> growth -> each initiative -> with your plan. A step's `to` never
 * goes below 0 (savings larger than the emissions stop at 0, like planKg). No
 * growth bar when people expect none.
 */
export function waterfallSteps(plan: TargetPlan, baseYear: number): WaterfallStep[] {
  const steps: WaterfallStep[] = [{ kind: 'base', label: `${baseYear}`, value: plan.baseKg }]
  let level = plan.baseKg
  if (Math.abs(plan.growthKg) > 1e-9) {
    steps.push({ kind: 'growth', label: plan.growthKg > 0 ? 'Growth' : 'Shrinking', from: level, to: plan.bauKg })
    level = plan.bauKg
  }
  const shown = plan.counted.length > WATERFALL_INITIATIVES ? plan.counted.slice(0, WATERFALL_INITIATIVES - 1) : plan.counted
  for (const initiative of shown) {
    const to = Math.max(0, level - initiative.kgPerYear)
    steps.push({ kind: 'initiative', label: initiative.title, id: initiative.id, from: level, to })
    level = to
  }
  const rest = plan.counted.slice(shown.length)
  if (rest.length) {
    const to = Math.max(0, level - rest.reduce((sum, initiative) => sum + initiative.kgPerYear, 0))
    steps.push({ kind: 'others', label: `${rest.length} more`, count: rest.length, from: level, to })
  }
  steps.push({ kind: 'plan', label: `${plan.year} with your plan`, value: plan.planKg })
  return steps
}
