import { Ban, CalendarClock, CircleCheck, CircleDot, type LucideIcon } from 'lucide-react'
import type { InitiativeStatus } from '@hub/shared/initiatives'
import { tonnesText } from '@/features/targets/format'

/*
  How initiatives read and look. Status: icon + label, never colour alone.
  Green = done; blue = under way; neutral = not started or cancelled. Not
  amber: amber means "waiting for someone" everywhere in the app.
*/

export const INITIATIVE_STATUS_STYLE: Record<InitiativeStatus, { icon: LucideIcon; pill: string; iconClass: string }> = {
  planned: {
    icon: CalendarClock,
    pill: 'bg-muted text-foreground ring-border',
    iconClass: 'text-muted-foreground',
  },
  in_progress: {
    icon: CircleDot,
    pill: 'bg-sky-50 text-sky-900 ring-sky-300/70 dark:bg-sky-950/50 dark:text-sky-200 dark:ring-sky-800',
    iconClass: 'text-sky-600 dark:text-sky-400',
  },
  done: {
    icon: CircleCheck,
    pill: 'bg-emerald-50 text-emerald-900 ring-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  cancelled: {
    icon: Ban,
    pill: 'bg-muted text-muted-foreground ring-border',
    iconClass: 'text-muted-foreground',
  },
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?'
}

/** "12.5 t CO2e a year" */
export const savingText = (kgPerYear: number) => `${tonnesText(kgPerYear)} t CO2e a year`

/** Tonnes as typed ("1,250.5") -> kg; NaN when it isn't a number */
export function kgFromTonnes(text: string) {
  const trimmed = text.trim().replace(/,/g, '')
  if (!/^\d*\.?\d+$|^\d+\.$/.test(trimmed)) return Number.NaN
  return Math.round(Number(trimmed) * 1000 * 1000) / 1000
}

/** kg -> tonnes for a form field, without floating-point noise */
export const tonnesField = (kg: number) => String(Math.round(kg) / 1000)
