import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Ellipsis, Settings2, Sparkles, Trash2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@hub/ui/components/alert-dialog'
import { Button } from '@hub/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@hub/ui/components/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { cn } from '@hub/ui/lib/utils'
import { reportSections, sectionStatus, type IfrsAnswer, type IfrsAnswers, type IfrsSectionStatus } from '@hub/shared/ifrs'
import { can } from '@hub/shared/permissions'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { HistorySheet } from '@/features/reports/history-sheet'
import { SaveLine } from '@/features/reports/save-line'
import { useAutosave, type ReportChanges } from '@/features/reports/use-autosave'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { DraftAllDialog } from './draft-all-dialog'
import { SECTION_STATUS, historyPartLabel, initials, periodText, reportTypeLabel, reportYearLabel } from './labels'
import {
  applyIfrsAnswers,
  forgetIfrsList,
  ifrsHistoryQueryOptions,
  ifrsReportQueryOptions,
  saveIfrsAnswers,
  sectionRow,
  sectionsToDraft,
  useDeleteReport,
  type AnswersSaved,
  type IfrsReport,
} from './queries'
import { SettingsDialog } from './report-dialogs'
import { SectionPanel } from './section-panel'
import { SectionStatusPill } from './section-status-pill'

/*
  "/reports/ifrs/2026?section=governance": one IFRS report. Sections on the
  left with their status and owner; the chosen section's questions and text
  on the right (on phones the sections are a dropdown above). Answers are
  saved automatically, like the other reports; the page owns them, so the
  statuses follow every click.
*/

export function IfrsReportPage({ year, sectionId }: { year: number; sectionId?: string }) {
  const { company } = useMe()
  const report = useQuery(ifrsReportQueryOptions(company!.id, year))
  const queryClient = useQueryClient()

  // The list's counts and "last edited" change while people work here
  useEffect(() => () => void forgetIfrsList(queryClient, company!.id), [company, queryClient])

  return (
    <>
      <PageHeader title="IFRS S1 & S2" />
      <PageBody className="max-w-7xl">
        <Link
          to="/reports/ifrs"
          className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          All reports
        </Link>
        {report.isPending ? (
          <div className="flex flex-col gap-4" aria-label="Loading the report">
            <Skeleton className="h-9 w-80" />
            <Skeleton className="h-96 w-full" />
          </div>
        ) : report.isError ? (
          <p className="text-sm text-destructive">
            {report.error instanceof ApiRequestError && report.error.status === 404
              ? 'There is no report for this financial year.'
              : errorMessage(report.error)}
          </p>
        ) : (
          <Workspace report={report.data} companyId={company!.id} sectionId={sectionId} />
        )}
      </PageBody>
    </>
  )
}

function Workspace({ report, companyId, sectionId }: { report: IfrsReport; companyId: string; sectionId?: string }) {
  const me = useMe()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const year = report.year
  const [answers, setAnswers] = useState<IfrsAnswers>(report.answers)
  const [dialog, setDialog] = useState<'settings' | 'delete' | 'draft-all' | null>(null)

  const save = useCallback(
    (changes: ReportChanges<IfrsAnswer>, options?: { keepalive?: boolean }) => saveIfrsAnswers(year, changes, options),
    [year],
  )
  const apply = useCallback(
    (changes: ReportChanges<IfrsAnswer>, saved?: AnswersSaved) => applyIfrsAnswers(queryClient, companyId, year, changes, saved),
    [companyId, queryClient, year],
  )
  const autosave = useAutosave<IfrsAnswer, AnswersSaved>({ save, apply })

  const change = useCallback(
    (key: string, value: IfrsAnswer | null) => {
      setAnswers((current) => {
        const next = { ...current }
        if (value === null) delete next[key]
        else next[key] = value
        return next
      })
      autosave.change(key, value)
    },
    [autosave],
  )

  const sections = reportSections(report.type)
  const statuses = useMemo(
    () =>
      new Map(
        sections.map((section) => [section.id, sectionStatus(section, { setup: report, answers }, sectionRow(report, section.id))]),
      ),
    [answers, report, sections],
  )
  const index = Math.max(
    0,
    sections.findIndex((section) => section.id === sectionId),
  )
  const current = sections[index]!
  const approved = [...statuses.values()].filter((status) => status === 'approved').length
  const goTo = (id: string) => void navigate({ to: '/reports/ifrs/$year', params: { year: String(year) }, search: { section: id } })

  return (
    <>
      <PageTitle
        title={`${reportTypeLabel(report.type)} · ${reportYearLabel(report)}`}
        infoLabel="About this report"
        info={
          <>
            {periodText(report.periodStart, report.periodEnd)}. Answer each section&apos;s questions, write its text, and approve it.
            Anyone working on reports can approve, their own work too. Question list version {report.listVersion}.
          </>
        }
        actions={
          <>
            <HistorySheet
              title={`the ${reportYearLabel(report)} report`}
              query={ifrsHistoryQueryOptions(companyId, year)}
              partLabel={historyPartLabel}
            />
            {report.aiProvider ? (
              <Button variant="outline" className="h-10 rounded-full" onClick={() => setDialog('draft-all')}>
                <Sparkles aria-hidden />
                Draft empty sections
              </Button>
            ) : null}
            <Button variant="outline" className="h-10 rounded-full" onClick={() => setDialog('settings')}>
              <Settings2 aria-hidden />
              Report settings
            </Button>
            {can(me.role, 'organization', 'update') ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-10 rounded-full" aria-label="More actions">
                    <Ellipsis aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem variant="destructive" onSelect={() => setDialog('delete')}>
                    <Trash2 aria-hidden />
                    Delete report
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <SaveLine status={autosave.status} updatedAt={report.updatedAt} updatedBy={report.updatedBy} onRetry={() => void autosave.flush()} />
        <span className={cn('text-sm tabular-nums', approved === sections.length ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground')}>
          {approved} of {sections.length} sections approved
        </span>
      </div>

      {/* Phones and tablets: the sections as a dropdown */}
      <Select value={current.id} onValueChange={goTo}>
        <SelectTrigger aria-label="Section" className="w-full data-[size=default]:h-10 lg:hidden">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {sections.map((section, number) => (
            <SelectItem key={section.id} value={section.id}>
              {number + 1}. {section.title} · {SECTION_STATUS[statuses.get(section.id)!].label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div className="grid gap-10 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <nav aria-label="Report sections" className="hidden lg:block">
          <ol className="sticky top-20 flex flex-col gap-0.5">
            {sections.map((section, number) => (
              <SectionLink
                key={section.id}
                year={year}
                id={section.id}
                number={number + 1}
                title={section.title}
                status={statuses.get(section.id)!}
                owner={sectionRow(report, section.id).assignee?.name ?? null}
                current={section.id === current.id}
              />
            ))}
          </ol>
        </nav>

        <SectionPanel
          key={current.id}
          companyId={companyId}
          me={{ id: me.user.id, name: me.user.name }}
          report={report}
          section={current}
          status={statuses.get(current.id)!}
          answers={answers}
          previous={sections[index - 1] ?? null}
          next={sections[index + 1] ?? null}
          onChange={change}
          onDiscard={autosave.discard}
          onBlur={() => void autosave.flush()}
          flushAnswers={autosave.flush}
        />
      </div>

      {dialog === 'settings' ? (
        <SettingsDialog companyId={companyId} report={report} beforeSave={autosave.flush} onClose={() => setDialog(null)} />
      ) : dialog === 'draft-all' && report.aiProvider ? (
        <DraftAllDialog
          companyId={companyId}
          report={report}
          provider={report.aiProvider}
          sections={sectionsToDraft(report, sections, answers)}
          beforeStart={autosave.flush}
          onClose={() => setDialog(null)}
        />
      ) : dialog === 'delete' ? (
        <DeleteDialog companyId={companyId} report={report} onClose={() => setDialog(null)} />
      ) : null}
    </>
  )
}

function SectionLink({
  year,
  id,
  number,
  title,
  status,
  owner,
  current,
}: {
  year: number
  id: string
  number: number
  title: string
  status: IfrsSectionStatus
  owner: string | null
  current: boolean
}) {
  return (
    <li>
      <Link
        to="/reports/ifrs/$year"
        params={{ year: String(year) }}
        search={{ section: id }}
        aria-current={current ? 'page' : undefined}
        className={cn(
          'flex flex-col gap-1.5 rounded-xl px-3 py-2.5 text-sm hover:bg-muted/60',
          current && 'bg-muted font-medium',
        )}
      >
        <span className="flex items-start justify-between gap-2">
          <span>
            <span className="text-muted-foreground tabular-nums">{number}.</span> {title}
          </span>
          {owner ? (
            <span
              title={`Owner: ${owner}`}
              className="flex size-6 shrink-0 items-center justify-center rounded-full bg-background text-[0.625rem] font-semibold ring-1 ring-border"
            >
              <span aria-hidden>{initials(owner)}</span>
              <span className="sr-only">Owner: {owner}</span>
            </span>
          ) : null}
        </span>
        <SectionStatusPill status={status} className="w-fit font-normal" />
      </Link>
    </li>
  )
}

function DeleteDialog({ companyId, report, onClose }: { companyId: string; report: IfrsReport; onClose: () => void }) {
  const navigate = useNavigate()
  const remove = useDeleteReport(companyId)
  const [failure, setFailure] = useState<string | null>(null)
  const name = `the ${reportYearLabel(report)} report`
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its answers, section texts, approvals and history are deleted for good. This can&apos;t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="rounded-full"
            disabled={remove.isPending}
            onClick={async (event) => {
              event.preventDefault() // keep the dialog open until it's done
              setFailure(null)
              try {
                await remove.mutateAsync(report.year)
                toast.success(`Deleted ${name}`)
                onClose()
                void navigate({ to: '/reports/ifrs' })
              } catch (error) {
                setFailure(errorMessage(error))
              }
            }}
          >
            {remove.isPending ? 'Deleting...' : 'Delete report'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
