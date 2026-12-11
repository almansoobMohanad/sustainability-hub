import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ListTodo, Plus, X } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { cn } from '@hub/ui/lib/utils'
import { INITIATIVE_STATUSES, INITIATIVE_STATUS_LABELS, type InitiativeStatus } from '@hub/shared/initiatives'
import { can } from '@hub/shared/permissions'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { useLoadMore } from '@/hooks/use-load-more'
import { errorMessage } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { INITIATIVE_STATUS_STYLE, savingText } from './format'
import { InitiativeDialog } from './initiative-dialog'
import { Assignees, InitiativeStatusPill, ProgressBar } from './parts'
import { initiativesQueryOptions, type InitiativeFilters, type InitiativeListItem } from './queries'

/*
  Initiatives: what the company does to reach its targets, newest first, 30 at
  a time (more load when the end of the list scrolls into view). Filters live
  in the URL (?status=done&scope=2&mine=true): "Current" = everything but
  cancelled. Everyone reads them; Admins and Managers add and change them; the
  people assigned update their progress on the initiative's page.
*/

const ALL = 'all'

export function InitiativesPage() {
  const me = useMe()
  const company = me.company!
  const canEdit = can(me.role, 'initiatives', 'update')
  const search = useSearch({ from: '/_app/reduction/initiatives/' })
  const navigate = useNavigate({ from: '/reduction/initiatives/' })
  const filters: InitiativeFilters = { status: search.status ?? 'current', scope: search.scope ?? null, mine: search.mine === true }
  const filtered = Boolean(search.status || search.scope || search.mine)
  const query = useInfiniteQuery(initiativesQueryOptions(company.id, filters))
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
  const counts = query.data?.pages[0]?.counts ?? undefined
  const [adding, setAdding] = useState(false)
  const thisYear = new Date().getFullYear()

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query
  const listEnd = useLoadMore({ hasMore: Boolean(hasNextPage), loading: isFetchingNextPage, loadMore: () => void fetchNextPage() })

  // New filters start at the top (otherwise the end of the list is still in view and more pages load by themselves)
  const filtersKey = JSON.stringify(filters)
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false
      return
    }
    window.scrollTo({ top: 0 })
  }, [filtersKey])

  function setFilter(changes: Partial<typeof search>) {
    void navigate({ search: (previous) => ({ ...previous, ...changes }), replace: true })
  }

  return (
    <>
      <PageHeader title="Initiatives" />
      <PageBody>
        <PageTitle
          title="Initiatives"
          info={
            <>
              <span>
                What your company does to cut emissions, with the saving each should bring. They count toward every current target of
                their scope: each target&apos;s page shows whether together they are enough.
              </span>
              <span>
                {canEdit
                  ? 'Anyone you assign can update its progress.'
                  : 'Admins and Managers add them; the people assigned update their progress.'}
              </span>
            </>
          }
          actions={
            canEdit ? (
              <Button className="h-9 rounded-full px-3 sm:px-4" onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                New initiative
              </Button>
            ) : null
          }
        />

        <div className="flex flex-wrap items-center gap-2">
          <StatusTabs value={filters.status} counts={counts} onChange={(status) => setFilter({ status: status === 'current' ? undefined : status })} />
          <Select
            value={filters.scope ? String(filters.scope) : ALL}
            onValueChange={(value) => setFilter({ scope: value === ALL ? undefined : (Number(value) as 1 | 2 | 3) })}
          >
            <SelectTrigger aria-label="Scope" className="w-32 rounded-full data-[size=default]:h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All scopes</SelectItem>
              {[1, 2, 3].map((scope) => (
                <SelectItem key={scope} value={String(scope)}>
                  Scope {scope}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            className={cn('h-9 rounded-full px-3.5', filters.mine && 'border-foreground/40 bg-muted')}
            aria-pressed={filters.mine}
            onClick={() => setFilter({ mine: filters.mine ? undefined : true })}
          >
            Assigned to me
          </Button>
          {filtered ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 rounded-full px-3 text-muted-foreground"
              onClick={() => void navigate({ search: {}, replace: true })}
            >
              <X aria-hidden />
              Reset
            </Button>
          ) : null}
        </div>

        <div className="overflow-hidden rounded-xl border">
          {query.isPending ? (
            <div className="space-y-3 p-4" aria-label="Loading initiatives">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-12 w-full" />
              ))}
            </div>
          ) : query.isError && items.length === 0 ? (
            <p role="alert" className="p-4 text-sm text-destructive">
              {errorMessage(query.error)}
            </p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted">
                <ListTodo className="size-5 text-muted-foreground" aria-hidden />
              </span>
              <p className="font-medium">{filtered ? 'No initiatives match these filters' : 'No initiatives yet'}</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {filtered
                  ? filters.mine
                    ? 'Nothing is assigned to you here.'
                    : 'Try another status or scope.'
                  : canEdit
                    ? 'Add what the company plans to do, such as solar panels or electric vans, with the saving each should bring.'
                    : 'An Admin or Manager adds the company’s initiatives here.'}
              </p>
              {canEdit && !filtered ? (
                <Button className="mt-1 rounded-full" onClick={() => setAdding(true)}>
                  <Plus aria-hidden />
                  Add an initiative
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="hidden grid-cols-[minmax(0,2.2fr)_6rem_minmax(0,1fr)_5rem_minmax(0,1.1fr)_minmax(0,0.9fr)] gap-4 bg-muted/40 px-4 py-2.5 text-xs font-medium text-muted-foreground lg:grid">
                <span>Initiative</span>
                <span>Scope</span>
                <span className="text-right">Saves a year</span>
                <span>From</span>
                <span>Progress</span>
                <span>Assigned to</span>
              </div>
              <ul className="divide-y lg:border-t">
                {items.map((item) => (
                  <Row key={item.id} item={item} />
                ))}
              </ul>
            </>
          )}
        </div>

        {hasNextPage ? (
          <div ref={listEnd} className="flex justify-center">
            <Button variant="outline" className="rounded-full" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
              {isFetchingNextPage ? 'Loading...' : 'Load more'}
            </Button>
          </div>
        ) : null}
      </PageBody>

      {adding ? (
        <InitiativeDialog
          companyId={company.id}
          meId={me.user.id}
          initiative={null}
          initialScope={filters.scope}
          thisYear={thisYear}
          onClose={() => setAdding(false)}
          onSaved={(saved) => void navigate({ to: '/reduction/initiatives/$initiativeId', params: { initiativeId: saved.id } })}
        />
      ) : null}
    </>
  )
}

function Row({ item }: { item: InitiativeListItem }) {
  return (
    <li>
      <Link
        to="/reduction/initiatives/$initiativeId"
        params={{ initiativeId: item.id }}
        className={cn(
          'grid min-w-0 grid-cols-1 gap-2 px-4 py-3 transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/60 lg:grid-cols-[minmax(0,2.2fr)_6rem_minmax(0,1fr)_5rem_minmax(0,1.1fr)_minmax(0,0.9fr)] lg:items-center lg:gap-4',
          item.status === 'cancelled' && 'opacity-70',
        )}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate font-medium">{item.title}</span>
          <InitiativeStatusPill status={item.status} />
        </span>
        {/* Phones and tablets: one line of facts under the name */}
        <span className="text-sm text-muted-foreground lg:hidden">
          Scope {item.scope} · {savingText(item.kgPerYear)} · from {item.startYear}
        </span>
        <span className="hidden text-sm lg:block">Scope {item.scope}</span>
        <span className="hidden text-right text-sm tabular-nums lg:block">{savingText(item.kgPerYear).replace(' a year', '')}</span>
        <span className="hidden text-sm tabular-nums lg:block">{item.startYear}</span>
        <ProgressBar value={item.progress} className="max-w-64" />
        <Assignees people={item.assignees} />
      </Link>
    </li>
  )
}

/** Status filter as a segmented control with counts; "Current" = all but cancelled */
function StatusTabs({
  value,
  counts,
  onChange,
}: {
  value: 'current' | InitiativeStatus
  counts?: Record<InitiativeStatus, number>
  onChange: (status: 'current' | InitiativeStatus) => void
}) {
  const current = counts ? counts.planned + counts.in_progress + counts.done : undefined
  const options: { value: 'current' | InitiativeStatus; label: string; count?: number }[] = [
    { value: 'current', label: 'Current', count: current },
    ...INITIATIVE_STATUSES.map((status) => ({ value: status, label: INITIATIVE_STATUS_LABELS[status], count: counts?.[status] })),
  ]
  return (
    <fieldset className="relative flex min-w-0 max-w-full overflow-x-auto rounded-full bg-muted p-1">
      <legend className="sr-only">Status</legend>
      {options.map((option) => {
        const style = option.value === 'current' ? null : INITIATIVE_STATUS_STYLE[option.value]
        const Icon = style?.icon
        return (
          <label
            key={option.value}
            className="flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-sm font-medium whitespace-nowrap text-muted-foreground transition-[color,background-color,box-shadow] hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50 sm:gap-1.5 sm:px-3 motion-reduce:transition-none"
          >
            <input
              type="radio"
              name="initiative-status"
              className="sr-only"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            {Icon && style ? <Icon className={cn('hidden size-3.5 sm:block', style.iconClass)} strokeWidth={2.5} aria-hidden /> : null}
            {option.label}
            {option.count !== undefined ? (
              <span className="min-w-5 rounded-full px-1.5 text-center text-xs tabular-nums text-muted-foreground">
                {formatNumber(option.count)}
              </span>
            ) : null}
          </label>
        )
      })}
    </fieldset>
  )
}
