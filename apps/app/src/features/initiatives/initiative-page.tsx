import { useState, type ReactNode } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Goal, MoreHorizontal, Pencil, TrendingDown } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hub/ui/components/dropdown-menu'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { cn } from '@hub/ui/lib/utils'
import { INITIATIVE_STATUS_LABELS, isInitiativeStatus } from '@hub/shared/initiatives'
import { can } from '@hub/shared/permissions'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { dateText } from '@/features/certifications/format'
import { whenText } from '@/features/reports/time'
import { tonnesText } from '@/features/targets/format'
import { errorMessage } from '@/lib/api'
import { savingText } from './format'
import { InitiativeDialog } from './initiative-dialog'
import { Assignees, InitiativeStatusPill, ProgressBar } from './parts'
import { DeleteInitiativeDialog, ProgressDialog } from './progress-dialog'
import {
  initiativeHistoryQueryOptions,
  initiativeQueryOptions,
  useUpdateProgress,
  type Initiative,
  type InitiativeEvent,
} from './queries'

/*
  One initiative: what it saves from when, how far it got, the targets it
  counts toward, its sources and people, and the progress log (every change
  and progress update with its note, newest first). Admins and Managers edit,
  cancel and take it up again; the people assigned update its progress;
  Admins delete a cancelled one for good.
*/

type OpenDialog = 'edit' | 'progress' | 'delete' | null

export function InitiativePage({ initiativeId }: { initiativeId: string }) {
  const me = useMe()
  const company = me.company!
  const manages = can(me.role, 'initiatives', 'update')
  const canDelete = can(me.role, 'initiatives', 'delete')
  const navigate = useNavigate()
  const query = useQuery(initiativeQueryOptions(company.id, initiativeId))
  const progress = useUpdateProgress(company.id)
  const [dialog, setDialog] = useState<OpenDialog>(null)
  const initiative = query.data
  const thisYear = new Date().getFullYear()

  const back = (
    <Button asChild variant="ghost" size="sm" className="w-fit rounded-full px-2 text-muted-foreground">
      <Link to="/reduction/initiatives">
        <ArrowLeft aria-hidden />
        All initiatives
      </Link>
    </Button>
  )

  if (query.isPending || query.isError || !initiative) {
    return (
      <>
        <PageHeader title="Initiatives" />
        <PageBody className="max-w-5xl">
          {back}
          {query.isPending ? (
            <>
              <Skeleton className="h-10 w-80" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </>
          ) : (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(query.error)}
            </p>
          )}
        </PageBody>
      </>
    )
  }

  const assigned = initiative.assignees.some((person) => person.id === me.user.id)
  const cancelled = initiative.status === 'cancelled'
  const canUpdate = manages || (assigned && !cancelled)

  async function setCancelled(value: boolean) {
    if (!initiative) return
    try {
      const saved = await progress.mutateAsync({
        id: initiative.id,
        revision: initiative.revision,
        status: value ? 'cancelled' : 'planned',
        progress: initiative.progress,
        note: null,
      })
      toast.success(value ? `Cancelled "${initiative.title}"` : `Took up "${initiative.title}" again`, {
        action: {
          label: 'Undo',
          onClick: () =>
            void progress
              .mutateAsync({ id: saved.id, revision: saved.revision, status: initiative.status, progress: initiative.progress, note: null })
              .catch((error) => toast.error(errorMessage(error))),
        },
      })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <>
      <PageHeader title="Initiatives" />
      <PageBody className="max-w-5xl">
        {back}
        <PageTitle
          title={initiative.title}
          actions={
            <>
              {canUpdate ? (
                <Button className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog('progress')}>
                  <TrendingDown aria-hidden />
                  Update progress
                </Button>
              ) : null}
              {manages ? (
                <Button variant="outline" className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog('edit')}>
                  <Pencil aria-hidden />
                  Edit
                </Button>
              ) : null}
              {manages ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-9 rounded-full text-muted-foreground" aria-label="More actions">
                      <MoreHorizontal aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    {cancelled ? (
                      <>
                        <DropdownMenuItem disabled={progress.isPending} onSelect={() => void setCancelled(false)}>
                          Take up again
                        </DropdownMenuItem>
                        {canDelete ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}>
                              Delete for good...
                            </DropdownMenuItem>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <DropdownMenuItem disabled={progress.isPending} onSelect={() => void setCancelled(true)}>
                        Cancel initiative
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </>
          }
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
          <InitiativeStatusPill status={initiative.status} />
          <span>Scope {initiative.scope}</span>
          <span aria-hidden>·</span>
          <span>
            Saves {savingText(initiative.kgPerYear)} from {initiative.startYear}
          </span>
        </div>

        <div className="flex max-w-md flex-col gap-1.5">
          <span className="text-sm text-muted-foreground">Progress</span>
          <ProgressBar value={initiative.progress} />
        </div>

        {initiative.description ? <p className="max-w-3xl text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{initiative.description}</p> : null}

        <div className="grid min-w-0 gap-5 md:grid-cols-3">
          <Section title="Counts toward">
            {cancelled ? (
              <p className="text-sm text-muted-foreground">Nothing while it&apos;s cancelled.</p>
            ) : initiative.targets.length ? (
              <ul className="flex flex-col gap-1.5">
                {initiative.targets.map((target) => (
                  <li key={target.id} className="flex min-w-0 items-start gap-1.5 text-sm">
                    <Goal className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <Link
                      to="/reduction/targets/$targetId"
                      params={{ targetId: target.id }}
                      className="min-w-0 underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                    >
                      {target.name}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No current target covers Scope {initiative.scope}.{' '}
                <Link to="/reduction/targets" className="underline underline-offset-4">
                  Targets
                </Link>
              </p>
            )}
          </Section>
          <Section title="Sources">
            {initiative.sources.length ? (
              <ul className="flex flex-col gap-1.5 text-sm">
                {initiative.sources.map((source) => (
                  <li key={source.id} className="min-w-0">
                    <span className="block [overflow-wrap:anywhere]">{source.name}</span>
                    <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{source.category}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">None chosen.</p>
            )}
          </Section>
          <Section title="Assigned to">
            {initiative.assignees.length ? (
              <ul className="flex flex-col gap-2 text-sm">
                {initiative.assignees.map((person) => (
                  <li key={person.id} className="flex min-w-0 items-center gap-2">
                    <Assignees people={[person]} />
                    <span className="truncate">
                      {person.name}
                      {person.id === me.user.id ? ' (you)' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nobody yet.</p>
            )}
          </Section>
        </div>

        <ProgressLog companyId={company.id} initiative={initiative} />

        <p className="text-xs text-muted-foreground">
          Added {initiative.createdBy ? `by ${initiative.createdBy.name} ` : ''}on {dateText(initiative.createdAt.slice(0, 10))}
        </p>
      </PageBody>

      {dialog === 'edit' ? (
        <InitiativeDialog
          companyId={company.id}
          meId={me.user.id}
          initiative={initiative}
          thisYear={thisYear}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'progress' ? (
        <ProgressDialog companyId={company.id} initiative={initiative} manages={manages} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'delete' ? (
        <DeleteInitiativeDialog
          companyId={company.id}
          initiative={initiative}
          onClose={() => setDialog(null)}
          onDeleted={() => void navigate({ to: '/reduction/initiatives' })}
        />
      ) : null}
    </>
  )
}

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('flex min-w-0 flex-col gap-3 rounded-xl border p-4', className)} aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

const FIELD_LABELS: Record<string, string> = {
  title: 'name',
  description: 'description',
  scope: 'scope',
  kgPerYear: 'expected saving',
  startYear: 'start year',
  status: 'status',
  progress: 'progress',
}

function fieldValue(field: string, value: unknown) {
  if (value === null || value === undefined) return 'none'
  if (field === 'kgPerYear' && typeof value === 'number') return `${tonnesText(value)} t a year`
  if (field === 'status' && isInitiativeStatus(value)) return INITIATIVE_STATUS_LABELS[value]
  if (field === 'progress') return `${String(value)}%`
  if (field === 'scope') return `Scope ${String(value)}`
  return String(value)
}

function eventText(event: InitiativeEvent) {
  switch (event.action) {
    case 'created':
      return 'added it'
    case 'updated': {
      const changed = Array.isArray(event.details.changed) ? (event.details.changed as string[]) : []
      const parts = changed.map((field) => FIELD_LABELS[field] ?? field)
      if (event.details.sources) parts.push('sources')
      if (event.details.assignees) parts.push('people assigned')
      return `changed the ${parts.join(', ') || 'details'}`
    }
    case 'progress':
      return event.details.status || event.details.progress ? 'updated the progress' : 'added a note'
    default:
      return 'changed it'
  }
}

/** "Status: Planned → In progress", "Assigned: + Mia Member, − Leo" */
function eventLines(event: InitiativeEvent) {
  const { details } = event
  const lines: string[] = []
  const before = (details.before ?? {}) as Record<string, unknown>
  const after = (details.after ?? {}) as Record<string, unknown>
  if (event.action === 'updated' && Array.isArray(details.changed)) {
    for (const field of details.changed as string[]) {
      if (field === 'description' || field === 'title') continue
      lines.push(`${(FIELD_LABELS[field] ?? field).replace(/^./, (c) => c.toUpperCase())}: ${fieldValue(field, before[field])} → ${fieldValue(field, after[field])}`)
    }
    if ((details.changed as string[]).includes('title')) lines.push(`Name: ${String(after.title ?? '')}`)
  }
  for (const [key, label] of [
    ['status', 'Status'],
    ['progress', 'Progress'],
  ] as const) {
    const change = details[key] as { before?: unknown; after?: unknown } | undefined
    if (event.action === 'progress' && change && typeof change === 'object') {
      lines.push(`${label}: ${fieldValue(key, change.before)} → ${fieldValue(key, change.after)}`)
    }
  }
  for (const [key, label] of [
    ['assignees', 'Assigned'],
    ['sources', 'Sources'],
  ] as const) {
    const change = details[key] as { added?: string[]; removed?: string[] } | string[] | undefined
    if (event.action === 'updated' && change && !Array.isArray(change)) {
      const parts = [...(change.added ?? []).map((name) => `+ ${name}`), ...(change.removed ?? []).map((name) => `− ${name}`)]
      if (parts.length) lines.push(`${label}: ${parts.join(', ')}`)
    }
    if (event.action === 'created' && Array.isArray(change) && change.length) lines.push(`${label}: ${change.join(', ')}`)
  }
  return lines
}

function ProgressLog({ companyId, initiative }: { companyId: string; initiative: Initiative }) {
  const history = useInfiniteQuery(initiativeHistoryQueryOptions(companyId, initiative.id))
  const items = history.data?.pages.flatMap((page) => page.items) ?? []
  return (
    <section aria-labelledby="progress-log" className="flex min-w-0 flex-col gap-3">
      <h3 id="progress-log" className="text-base font-semibold">
        Progress log
      </h3>
      <div className="overflow-hidden rounded-xl border">
        {history.isPending ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : history.isError ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {errorMessage(history.error)}
          </p>
        ) : (
          <ol className="divide-y">
            {items.map((event) => {
              const note = typeof event.details.note === 'string' ? event.details.note : null
              const lines = eventLines(event)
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
                  {note ? <p className="border-l-2 pl-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p> : null}
                  <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
                    {whenText(event.createdAt, event.createdAt)}
                  </time>
                </li>
              )
            })}
          </ol>
        )}
      </div>
      {history.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          className="w-fit rounded-full"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {history.isFetchingNextPage ? 'Loading...' : 'Show older'}
        </Button>
      ) : null}
    </section>
  )
}
