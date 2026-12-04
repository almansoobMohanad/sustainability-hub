import { Circle, CircleAlert, CircleCheck, Eye, PenLine, RotateCcw, type LucideIcon } from 'lucide-react'
import { IFRS_REPORT_TYPE_INFO, IFRS_SECTIONS, financialYearLabel, type IfrsSectionStatus } from '@hub/shared/ifrs'

/*
  How the IFRS pages name and show things. Section statuses follow the app's
  rule (AGENTS.md "UI design"): icon + label, never colour alone, and AMBER
  means "waiting for someone" (information to give, a text to review, a
  change to check). Green = approved; the rest are quiet.
*/

const QUIET = 'bg-muted text-muted-foreground ring-border'
const AMBER = 'bg-amber-50 text-amber-900 ring-amber-300/70 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800'
const GREEN = 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800'

export const SECTION_STATUS: Record<
  IfrsSectionStatus,
  { label: string; icon: LucideIcon; pill: string; iconClass: string; waiting: boolean }
> = {
  not_started: { label: 'Not started', icon: Circle, pill: QUIET, iconClass: '', waiting: false },
  needs_information: {
    label: 'Needs information',
    icon: CircleAlert,
    pill: AMBER,
    iconClass: 'text-amber-600 dark:text-amber-400',
    waiting: true,
  },
  ready_to_write: { label: 'Ready to write', icon: PenLine, pill: QUIET, iconClass: '', waiting: false },
  to_review: { label: 'To review', icon: Eye, pill: AMBER, iconClass: 'text-amber-600 dark:text-amber-400', waiting: true },
  approved: {
    label: 'Approved',
    icon: CircleCheck,
    pill: GREEN,
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    waiting: false,
  },
  check_again: {
    label: 'Check again',
    icon: RotateCcw,
    pill: AMBER,
    iconClass: 'text-amber-600 dark:text-amber-400',
    waiting: true,
  },
}

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

export const reportTypeLabel = (type: keyof typeof IFRS_REPORT_TYPE_INFO) => IFRS_REPORT_TYPE_INFO[type].label

/** "FY2026 (Jul 2025 to Jun 2026)" or "2026", from the report's own dates (the company's year end may have changed since) */
export function reportYearLabel({ year, periodEnd }: { year: number; periodEnd: string }) {
  return financialYearLabel(year, Number(periodEnd.slice(5, 7)))
}

/** "1 Jan 2026 to 31 Dec 2026" */
export function periodText(start: string, end: string) {
  const date = (value: string) =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${date(start)} to ${date(end)}`
}

const SECTION_TITLES = new Map(IFRS_SECTIONS.map((section) => [section.id, section.title]))

/** A changed part in the history ("governance:text" -> "Governance: text") */
export function historyPartLabel(part: string) {
  if (part === 'created') return 'Started the report'
  if (part === 'settings') return 'Report settings'
  const [id, what] = part.split(':')
  const title = SECTION_TITLES.get(id!) ?? id
  switch (what) {
    case 'text':
      return `${title}: text`
    case 'assigned':
      return `${title}: owner`
    case 'approved':
      return `${title}: approved`
    case 'ai_text':
      return `${title}: text drafted with AI`
    case 'ai_draft':
      return `${title}: new AI draft`
    case 'ai_used':
      return `${title}: AI draft used`
    case 'ai_declined':
      return `${title}: AI draft not used`
    default:
      return `${title}: answers`
  }
}

/** Initials for a small avatar ("Aisyah Rahman" -> "AR") */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join('') || '?'
