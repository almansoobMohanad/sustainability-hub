import { useInfiniteQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@hub/ui/components/sheet'
import { Skeleton } from '@hub/ui/components/skeleton'
import { KIND_LABELS, PRESET_INFO, formatPercent, isTargetKind, isTargetPreset, scopesLabel, type Milestone } from '@hub/shared/targets'
import { whenText } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { tonnesText } from './format'
import { targetHistoryQueryOptions, type TargetEvent } from './queries'

/*
  Who set, changed, archived or deleted which target, and changed the business
  metrics, newest first, in pages of 20. With a target: only its own events
  (its changes and reasons, which reports ask for). Loaded only when opened.
*/

const FIELD_LABELS: Record<string, string> = {
  name: 'name',
  scopes: 'scopes',
  kind: 'measure',
  metricId: 'business metric',
  baseYear: 'base year',
  targetYear: 'target year',
  reductionPercent: 'reduction',
  preset: 'starting point',
  milestones: 'milestones',
  notes: 'notes',
}

function fieldValue(field: string, value: unknown): string | null {
  if (value === null || value === undefined) return 'none'
  switch (field) {
    case 'scopes':
      return Array.isArray(value) ? scopesLabel(value as number[]) : null
    case 'kind':
      return isTargetKind(value) ? KIND_LABELS[value] : null
    case 'preset':
      return isTargetPreset(value) ? PRESET_INFO[value].label : null
    case 'reductionPercent':
      return typeof value === 'number' ? formatPercent(value) : null
    case 'baseYear':
    case 'targetYear':
    case 'name':
      return String(value)
    case 'milestones':
      return Array.isArray(value) && value.length
        ? (value as Milestone[]).map((milestone) => `${milestone.year}: ${formatPercent(milestone.reductionPercent)}`).join(', ')
        : 'none'
    default:
      // Notes and metric ids aren't repeated in the history
      return null
  }
}

const named = (details: Record<string, unknown>) => (typeof details.name === 'string' ? `“${details.name}”` : 'a target')

function eventText(event: TargetEvent) {
  const { details } = event
  switch (event.action) {
    case 'created':
      return `set ${named(details)}`
    case 'updated': {
      const changed = Array.isArray(details.changed) ? (details.changed as string[]) : []
      return `changed the ${changed.map((field) => FIELD_LABELS[field] ?? field).join(', ') || 'details'} of ${named(details)}`
    }
    case 'rebased':
      return `updated the base year figures of ${named(details)}`
    case 'plan':
      return `changed the business-as-usual growth of ${named(details)}`
    case 'archived':
      return `archived ${named(details)}`
    case 'restored':
      return `restored ${named(details)}`
    case 'deleted':
      return `deleted ${named(details)}`
    case 'metric_created':
      return `added the business metric ${String(details.name)} (${String(details.unit)})`
    case 'metric_updated':
      return `renamed a business metric to ${String(details.name)} (${String(details.unit)})`
    case 'metric_deleted':
      return `deleted the business metric ${String(details.name)}`
    case 'metric_values': {
      const values = Array.isArray(details.values) ? (details.values as { year: number }[]) : []
      return `changed ${String(details.name)} for ${values.map((value) => value.year).join(', ')}`
    }
    default:
      return 'changed a target'
  }
}

/** "Base year: 2022 → 2023", one line per changed field (notes and metric ids left out) */
function changeLines(event: TargetEvent) {
  const { details } = event
  const lines: string[] = []
  if (event.action === 'updated' && Array.isArray(details.changed)) {
    const before = (details.before ?? {}) as Record<string, unknown>
    const after = (details.after ?? {}) as Record<string, unknown>
    for (const field of details.changed as string[]) {
      const from = fieldValue(field, before[field])
      const to = fieldValue(field, after[field])
      if (from !== null && to !== null) lines.push(`${FIELD_LABELS[field] ?? field}: ${from} → ${to}`)
    }
  }
  const growth = details.growthPercent as { before?: number | null; after?: number | null } | undefined
  if (event.action === 'plan' && growth && typeof growth === 'object') {
    const text = (value: number | null | undefined) => (typeof value === 'number' ? `${formatPercent(value)} a year` : 'none')
    lines.push(`Growth: ${text(growth.before)} → ${text(growth.after)}`)
  }
  const baseKg = details.baseKg as { before?: number; after?: number } | number | undefined
  if (baseKg && typeof baseKg === 'object' && typeof baseKg.before === 'number' && typeof baseKg.after === 'number') {
    lines.push(`Base year emissions: ${tonnesText(baseKg.before)} → ${tonnesText(baseKg.after)} t CO2e`)
  }
  return lines
}

export function TargetHistorySheet({ companyId, targetId, title }: { companyId: string; targetId?: string; title: string }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" className="h-9 rounded-full">
          <History aria-hidden />
          History
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>Who changed what and why, newest first.</SheetDescription>
        </SheetHeader>
        <HistoryList companyId={companyId} targetId={targetId} />
      </SheetContent>
    </Sheet>
  )
}

function HistoryList({ companyId, targetId }: { companyId: string; targetId?: string }) {
  const history = useInfiniteQuery(targetHistoryQueryOptions(companyId, targetId))
  const items = history.data?.pages.flatMap((page) => page.items) ?? []

  if (history.isPending) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }
  if (history.isError) return <p className="p-4 text-sm text-destructive">{errorMessage(history.error)}</p>
  if (items.length === 0) return <p className="p-4 text-sm text-muted-foreground">Nothing yet.</p>

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ol className="divide-y">
        {items.map((event) => {
          const reason = typeof event.details.reason === 'string' ? event.details.reason : null
          const lines = changeLines(event)
          return (
            <li key={event.id} className="flex flex-col gap-1 px-4 py-3">
              <p className="text-sm [overflow-wrap:anywhere]">
                <span className="font-medium">{event.actor?.name ?? 'A former member'}</span> {eventText(event)}
              </p>
              {lines.length ? (
                <ul className="text-xs text-muted-foreground">
                  {lines.map((line) => (
                    <li key={line} className="[overflow-wrap:anywhere]">
                      {line}
                    </li>
                  ))}
                </ul>
              ) : null}
              {reason ? <p className="border-l-2 pl-2 text-sm [overflow-wrap:anywhere]">{reason}</p> : null}
              <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
                {whenText(event.createdAt, event.createdAt)}
              </time>
            </li>
          )
        })}
      </ol>
      {history.hasNextPage ? (
        <div className="p-4">
          <Button variant="outline" size="sm" className="rounded-full" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? 'Loading...' : 'Show older'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
