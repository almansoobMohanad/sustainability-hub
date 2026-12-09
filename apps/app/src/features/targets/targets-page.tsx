import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, Goal, Plus, Ruler, TriangleAlert } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Skeleton } from '@hub/ui/components/skeleton'
import { cn } from '@hub/ui/lib/utils'
import { TARGET_LIMITS } from '@hub/shared/targets'
import { can } from '@hub/shared/permissions'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { errorMessage } from '@/lib/api'
import { coverageText, goalText } from './format'
import { TargetHistorySheet } from './history-sheet'
import { MetricsDialog } from './metrics-dialog'
import { targetsQueryOptions, type Target } from './queries'
import { TargetDialog } from './target-dialog'
import { TargetProgressBar, TargetStatusPill } from './target-parts'

/*
  Targets: the company's reduction targets, each with where it stands (from
  verified entries of complete years) and how far towards its reduction it
  got. Everyone in the company sees them; Admins and Managers set and change
  them and keep the business metrics of intensity targets.
*/

export function TargetsPage() {
  const me = useMe()
  const company = me.company!
  const canEdit = can(me.role, 'targets', 'update')
  const query = useQuery(targetsQueryOptions(company.id))
  const [dialog, setDialog] = useState<'new' | 'metrics' | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const data = query.data
  const current = data?.targets.filter((target) => !target.archivedAt) ?? []
  const archived = data?.targets.filter((target) => target.archivedAt) ?? []
  const thisYear = data?.thisYear ?? new Date().getFullYear()
  const firstYear = Math.min(thisYear - 5, ...(data?.targets.map((target) => target.baseYear) ?? []))
  const full = (data?.targets.length ?? 0) >= TARGET_LIMITS.perCompany

  return (
    <>
      <PageHeader title="Targets" />
      <PageBody className="max-w-5xl">
        <PageTitle
          title="Targets"
          info={
            <>
              <span>
                Your company&apos;s emission reduction targets. Progress is measured on verified entries of complete calendar years against
                each target&apos;s base year, and compared with its path to the target year.
              </span>
              <span>{canEdit ? 'Everyone in the company can see them.' : 'Admins and Managers set and change them.'}</span>
            </>
          }
          actions={
            <>
              <TargetHistorySheet companyId={company.id} title="History of targets" />
              {canEdit ? (
                <>
                  <Button variant="outline" className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog('metrics')}>
                    <Ruler aria-hidden />
                    Business metrics
                  </Button>
                  <Button className="h-9 rounded-full px-3 sm:px-4" disabled={!data || full} onClick={() => setDialog('new')}>
                    <Plus aria-hidden />
                    New target
                  </Button>
                </>
              ) : null}
            </>
          }
        />

        <div className="overflow-hidden rounded-xl border">
          {query.isPending ? (
            <div className="space-y-3 p-4" aria-label="Loading targets">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : query.isError ? (
            <p role="alert" className="p-4 text-sm text-destructive">
              {errorMessage(query.error)}
            </p>
          ) : current.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted">
                <Goal className="size-5 text-muted-foreground" aria-hidden />
              </span>
              <p className="font-medium">{archived.length ? 'No current target' : 'No reduction target yet'}</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {canEdit
                  ? 'Set a target from a base year with verified data, for example 4.2% less every year for Scope 1 and 2 (the 1.5 °C pace).'
                  : 'An Admin or Manager sets the company’s reduction targets here.'}
              </p>
              {canEdit ? (
                <Button className="mt-1 rounded-full" onClick={() => setDialog('new')}>
                  <Plus aria-hidden />
                  Set a target
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="divide-y">
              {current.map((target) => (
                <TargetRow key={target.id} target={target} canEdit={canEdit} />
              ))}
            </ul>
          )}
        </div>

        {archived.length ? (
          <section aria-labelledby="archived-targets" className="flex flex-col gap-3">
            <Button
              variant="ghost"
              className="w-fit rounded-full px-3 text-muted-foreground"
              aria-expanded={showArchived}
              onClick={() => setShowArchived(!showArchived)}
            >
              {showArchived ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
              <span id="archived-targets">Archived ({archived.length})</span>
            </Button>
            {showArchived ? (
              <ul className="divide-y overflow-hidden rounded-xl border">
                {archived.map((target) => (
                  <TargetRow key={target.id} target={target} canEdit={canEdit} />
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </PageBody>

      {dialog === 'new' && data ? (
        <TargetDialog companyId={company.id} target={null} metrics={data.metrics} thisYear={thisYear} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'metrics' && data ? (
        <MetricsDialog companyId={company.id} metrics={data.metrics} thisYear={thisYear} firstYear={firstYear} onClose={() => setDialog(null)} />
      ) : null}
    </>
  )
}

function TargetRow({ target, canEdit }: { target: Target; canEdit: boolean }) {
  const archived = Boolean(target.archivedAt)
  return (
    <li className="relative">
      <Link
        to="/reduction/targets/$targetId"
        params={{ targetId: target.id }}
        className={cn(
          'grid min-w-0 grid-cols-1 gap-3 px-4 py-4 transition-colors outline-none hover:bg-muted/40 focus-visible:bg-muted/60 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-center',
          archived && 'opacity-70',
        )}
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{target.name}</p>
          <p className="truncate text-sm text-muted-foreground">
            {coverageText(target)} · {goalText(target)}
          </p>
          {target.progress.base.changed && canEdit && !archived ? (
            <p className="mt-1 flex items-center gap-1 text-xs text-amber-800 dark:text-amber-300">
              <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-400" aria-hidden />
              The {target.baseYear} figures changed since the target was set
            </p>
          ) : null}
        </div>
        <TargetProgressBar target={target} />
        <TargetStatusPill status={target.progress.status} className="w-fit" />
      </Link>
    </li>
  )
}
