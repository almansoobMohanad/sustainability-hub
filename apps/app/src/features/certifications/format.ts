import { CalendarDays, CircleCheck, CircleX, Clock, type LucideIcon } from 'lucide-react'
import { COSIRI_LEVELS, cosiriLevelText, cosiriVersionLabel, type CertificationStatus } from '@hub/shared/certifications'

/* How certifications read and look in the app */

/** Today in the person's own time zone, YYYY-MM-DD */
export function localToday(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** "20 Nov 2025" from YYYY-MM-DD (no time zone shifts) */
export function dateText(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** "COSIRI-24 · 3 stars (Defined)" */
export function assessmentTitle(certification: { version: string; level: number | null }) {
  const version = cosiriVersionLabel(certification.version)
  return certification.level === null ? version : `${version} · ${cosiriLevelText(certification.level)}`
}

/** "COSIRI-24 of 20 Nov 2025", for the history and confirmations */
export function assessmentName(certification: { version?: string; assessedOn?: string }) {
  const version = certification.version ? cosiriVersionLabel(certification.version) : 'COSIRI'
  return certification.assessedOn ? `${version} of ${dateText(certification.assessedOn)}` : `${version} assessment`
}

export const LEVEL_OPTIONS = COSIRI_LEVELS.map(({ level }) => ({ value: String(level), label: cosiriLevelText(level) }))

/**
 * Status from "valid until": always icon + label. Green = valid, amber =
 * expires within 90 days (someone should renew it), red = expired, neutral =
 * no end date given.
 */
export const STATUS_STYLE: Record<CertificationStatus, { label: string; icon: LucideIcon; pill: string; iconClass: string }> = {
  valid: {
    label: 'Valid',
    icon: CircleCheck,
    pill: 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  expires_soon: {
    label: 'Expires soon',
    icon: Clock,
    pill: 'bg-amber-50 text-amber-900 ring-amber-300/70 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800',
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
  expired: {
    label: 'Expired',
    icon: CircleX,
    pill: 'bg-red-50 text-red-900 ring-red-300/70 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-800',
    iconClass: 'text-red-600 dark:text-red-400',
  },
  no_end_date: {
    label: 'No end date',
    icon: CalendarDays,
    pill: 'bg-muted text-muted-foreground ring-border',
    iconClass: 'text-muted-foreground',
  },
}

/** Field names in the history ("changed the star level and valid until") */
export const FIELD_LABELS: Record<string, string> = {
  version: 'version',
  level: 'star level',
  score: 'score',
  reference: 'assessment number',
  site: 'site',
  assessorName: 'assessor',
  assessorId: 'assessor ID',
  assessorOrganisation: "assessor's organisation",
  assessedOn: 'assessment date',
  issuedOn: 'issue date',
  validUntil: 'valid until',
  notes: 'notes',
}

/** "a, b and c" */
export function listText(items: string[]) {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}
