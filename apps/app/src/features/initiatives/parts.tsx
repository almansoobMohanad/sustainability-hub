import { Avatar, AvatarFallback, AvatarImage } from '@hub/ui/components/avatar'
import { cn } from '@hub/ui/lib/utils'
import { INITIATIVE_STATUS_LABELS, type InitiativeStatus } from '@hub/shared/initiatives'
import { INITIATIVE_STATUS_STYLE, initials } from './format'
import type { Assignee } from './queries'

/* Status pills, progress bars and the people assigned (styles in format.ts) */

export function InitiativeStatusPill({ status, className }: { status: InitiativeStatus; className?: string }) {
  const style = INITIATIVE_STATUS_STYLE[status]
  const Icon = style.icon
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        style.pill,
        className,
      )}
    >
      <Icon className={cn('size-3.5', style.iconClass)} strokeWidth={2.5} aria-hidden />
      {INITIATIVE_STATUS_LABELS[status]}
    </span>
  )
}

/** A thin bar with the percentage as text next to it (the bar is decoration) */
export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      <span className="h-1.5 w-full min-w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className="block h-full rounded-full bg-emerald-600 dark:bg-emerald-400" style={{ width: `${value}%` }} />
      </span>
      <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{value}%</span>
    </span>
  )
}

/** Overlapping avatars (the first 3, then "+2"), with everyone's names for screen readers and the tooltip */
export function Assignees({ people, className }: { people: Assignee[]; className?: string }) {
  if (people.length === 0) return <span className={cn('text-xs text-muted-foreground', className)}>Nobody yet</span>
  const names = people.map((person) => person.name).join(', ')
  const shown = people.slice(0, 3)
  return (
    <span className={cn('flex items-center', className)} title={names}>
      <span className="sr-only">Assigned to {names}</span>
      {shown.map((person) => (
        <Avatar key={person.id} className="-ml-1.5 size-6 ring-2 ring-background first:ml-0" aria-hidden>
          {person.image ? <AvatarImage src={person.image} alt="" referrerPolicy="no-referrer" /> : null}
          <AvatarFallback className="text-[10px]">{initials(person.name)}</AvatarFallback>
        </Avatar>
      ))}
      {people.length > shown.length ? (
        <span className="ml-1 text-xs text-muted-foreground" aria-hidden>
          +{people.length - shown.length}
        </span>
      ) : null}
    </span>
  )
}
