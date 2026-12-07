import { Fragment, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Archive, FileText, Layers, MoreHorizontal, Plus, Zap } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hub/ui/components/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { can } from '@hub/shared/permissions'
import { SECTOR_INFO } from '@hub/shared/sectors'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { SCOPE_INFO } from '@/features/emissions/types'
import { errorMessage } from '@/lib/api'
import { AddSourcesDialog } from './add-sources-dialog'
import { FactorsDialog } from './factors-dialog'
import { selectableYears, unitLabel } from './format'
import { archivedSourcesQueryOptions, type ArchivedSource } from './own-factors'
import { DeleteSourceDialog, NewSourceDialog, RenameSourceDialog } from './own-source-dialogs'
import {
  companySettingsQueryOptions,
  companySourcesQueryOptions,
  factorLibraryQueryOptions,
  useAddCompanySources,
  useRemoveCompanySource,
  type CompanySource,
} from './queries'
import { SourceRow, SourcesByScope } from './source-list'

/*
  Emission sources: what the company measures. The Add emissions form offers
  only these. Everyone sees the list, the factors for a chosen year (this year
  by default) and, per source, its factors of every year. Admins and Managers
  add and remove sources (with Undo), set their own factors, and add their own
  sources. An own source that is no longer tracked is "archived": listed below,
  to restore or (if no entry uses it) delete.
*/

type OpenDialog =
  | { kind: 'add' }
  | { kind: 'new' }
  | { kind: 'factors' | 'rename'; source: CompanySource }
  | { kind: 'delete'; source: ArchivedSource }

export function EmissionSourcesPage() {
  const me = useMe()
  const company = me.company!
  const canManage = can(me.role, 'sources', 'update')
  const [year, setYear] = useState(() => new Date().getFullYear())
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const closeDialog = () => setDialog(null)

  const library = useQuery(factorLibraryQueryOptions)
  const settings = useQuery(companySettingsQueryOptions(company.id))
  const sources = useQuery(companySourcesQueryOptions(company.id, year))
  const archived = useQuery(archivedSourcesQueryOptions(company.id))
  const add = useAddCompanySources(company.id)
  const remove = useRemoveCompanySource(company.id)

  // Companies older than this setting recorded their electricity with the UK's factors
  const gridMissing =
    settings.data?.electricityRegion === null &&
    can(me.role, 'organization', 'update') &&
    (sources.data?.sources ?? []).some((source) => !source.own && source.category === 'UK electricity')

  const years = library.data
    ? selectableYears(
        library.data.years.map((entry) => entry.year),
        new Date(),
        sources.data?.firstOwnFactorYear ?? null,
      )
    : [year]
  const sector = settings.data?.sector ?? null
  const list = sources.data?.sources ?? []

  async function trackAgain(source: { id: string; name: string; own: boolean; defaultUnit: string | null }) {
    try {
      await add.mutateAsync([{ sourceId: source.id, defaultUnit: source.defaultUnit }])
      toast.success(source.own ? `Restored ${source.name}` : `Tracking ${source.name} again`)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  async function removeSource(source: CompanySource) {
    try {
      await remove.mutateAsync(source.id)
      toast.success(source.own ? `Archived ${source.name}` : `Stopped tracking ${source.name}`, {
        action: { label: 'Undo', onClick: () => void trackAgain(source) },
      })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  function sourceActions(source: CompanySource) {
    if (!canManage) {
      return (
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 text-muted-foreground"
          aria-label={`Factors of ${source.name}`}
          onClick={() => setDialog({ kind: 'factors', source })}
        >
          <FileText aria-hidden />
        </Button>
      )
    }
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label={`Actions for ${source.name}`}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem onSelect={() => setDialog({ kind: 'factors', source })}>
            {source.own ? 'Factors...' : 'Factors, or set your own...'}
          </DropdownMenuItem>
          {source.own ? (
            <DropdownMenuItem onSelect={() => setDialog({ kind: 'rename', source })}>Rename...</DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={remove.isPending} onSelect={() => void removeSource(source)}>
            {source.own ? 'Archive' : 'Stop tracking'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <>
      <PageHeader title="Emission sources" />
      <PageBody className="max-w-5xl">
        <PageTitle
          title="Emission sources"
          info={
            <>
              <span>
                What {company.name} measures. The Add emissions form offers only these sources.
                {sector ? ` The list started from the ${SECTOR_INFO[sector].label.toLowerCase()} template.` : null}
              </span>
              <span>
                The factor shown is the one for the chosen reporting year.
                {canManage
                  ? " Use a source's menu to see its other years or set your own factor. Add built-in sources picks from the built-in factor library; Create own source is for something it doesn't have, with your own factor."
                  : " Open a source's factors to see its other years."}
              </span>
            </>
          }
          actions={
            <>
              <Select value={String(year)} onValueChange={(value) => setYear(Number(value))}>
                <SelectTrigger aria-label="Reporting year of the factors" className="w-24 rounded-full data-[size=default]:h-9 sm:w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map((option) => (
                    <SelectItem key={option} value={String(option)}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {canManage ? (
                <>
                  <Button variant="outline" className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog({ kind: 'new' })}>
                    Create own source
                  </Button>
                  <Button className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog({ kind: 'add' })}>
                    <Plus aria-hidden />
                    Add built-in sources
                  </Button>
                </>
              ) : null}
            </>
          }
        />

        {gridMissing ? (
          <div
            role="note"
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-amber-50 px-4 py-3 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:ring-amber-800"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/60">
              <Zap className="size-4 text-amber-700 dark:text-amber-300" strokeWidth={2.5} aria-hidden />
            </span>
            <p className="min-w-0 flex-1 basis-56 text-sm text-amber-950 dark:text-amber-100">
              <span className="font-semibold">Your electricity uses the UK&apos;s factor.</span> Choose your own grid: in
              Malaysia the factor can be several times higher.
            </p>
            <Button
              asChild
              size="sm"
              className="h-8 rounded-full bg-amber-600 px-3.5 text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-amber-950 dark:hover:bg-amber-400"
            >
              <Link to="/settings/company" hash="settings-electricity">
                Choose your grid
              </Link>
            </Button>
          </div>
        ) : null}

        <div className="overflow-hidden rounded-xl border">
          {sources.isPending ? (
            <div className="space-y-3 p-4" aria-label="Loading emission sources">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          ) : sources.isError ? (
            <p role="alert" className="p-4 text-sm text-destructive">
              {errorMessage(sources.error)}
            </p>
          ) : list.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted">
                <Layers className="size-5 text-muted-foreground" aria-hidden />
              </span>
              <p className="font-medium">No emission sources yet</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {canManage
                  ? 'Add the sources your company uses: fuels, electricity, refrigerants, travel, waste.'
                  : 'An Admin or Manager chooses which sources the company tracks.'}
              </p>
              {canManage ? (
                <Button className="mt-1 rounded-full" onClick={() => setDialog({ kind: 'add' })}>
                  <Plus aria-hidden />
                  Add built-in sources
                </Button>
              ) : null}
            </div>
          ) : (
            <SourcesByScope
              sources={list}
              renderRow={(source) => (
                <SourceRow key={source.id} source={source} year={year} action={sourceActions(source)} />
              )}
            />
          )}
        </div>

        {archived.data && archived.data.length > 0 ? (
          <section aria-labelledby="archived-heading" className="overflow-hidden rounded-xl border">
            <h3
              id="archived-heading"
              className="flex items-center gap-2 bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground"
            >
              <Archive className="size-3.5" aria-hidden />
              <span className="text-foreground">Archived</span>
              <span className="hidden sm:inline">not offered for new entries</span>
              <span className="ml-auto tabular-nums">
                {archived.data.length} {archived.data.length === 1 ? 'source' : 'sources'}
              </span>
            </h3>
            <ul className="divide-y border-t">
              {archived.data.map((source) => (
                <li key={source.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium [overflow-wrap:anywhere]">{source.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {SCOPE_INFO[source.scope].label} · {source.category} · {unitLabel(source.unit)}
                    </p>
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="rounded-full"
                        disabled={add.isPending}
                        aria-label={`Restore ${source.name}`}
                        onClick={() => void trackAgain({ ...source, own: true, defaultUnit: source.unit })}
                      >
                        Restore
                      </Button>
                      {source.used ? null : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="rounded-full text-destructive"
                          aria-label={`Delete ${source.name}`}
                          onClick={() => setDialog({ kind: 'delete', source })}
                        >
                          Delete
                        </Button>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* Attribution (e.g. the Open Government Licence asks for it), and who to ask for changes */}
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {library.data ? (
            <p>
              Built-in factors:{' '}
              {library.data.libraries.map((entry, index) => (
                <Fragment key={entry.code}>
                  {index > 0 ? '; ' : null}
                  {entry.title} ({entry.publisher},{' '}
                  <a href={entry.licenceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                    {entry.licence}
                  </a>
                  )
                </Fragment>
              ))}
              .
            </p>
          ) : null}
          {!canManage ? (
            <p>
              Need another source? Ask an Admin or Manager (see{' '}
              <Link to="/settings/members" className="underline underline-offset-4">
                Members
              </Link>
              ).
            </p>
          ) : null}
        </div>
      </PageBody>

      {canManage ? (
        <AddSourcesDialog
          companyId={company.id}
          year={year}
          sector={sector}
          region={settings.data?.electricityRegion ?? 'uk'}
          trackedIds={new Set(list.map((source) => source.id))}
          open={dialog?.kind === 'add'}
          onOpenChange={(open) => setDialog(open ? { kind: 'add' } : null)}
          onCreateOwn={() => setDialog({ kind: 'new' })}
        />
      ) : null}
      {dialog?.kind === 'new' ? <NewSourceDialog companyId={company.id} onClose={closeDialog} /> : null}
      {dialog?.kind === 'factors' ? (
        <FactorsDialog
          companyId={company.id}
          source={dialog.source}
          year={year}
          canManage={canManage}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <RenameSourceDialog companyId={company.id} source={dialog.source} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteSourceDialog companyId={company.id} source={dialog.source} onClose={closeDialog} />
      ) : null}
    </>
  )
}
