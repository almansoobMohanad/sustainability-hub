import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight, FilePlus2 } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Skeleton } from '@hub/ui/components/skeleton'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { editedWhen } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { periodText, reportTypeLabel, reportYearLabel } from './labels'
import { ifrsListQueryOptions, type IfrsListItem } from './queries'
import { NewReportDialog } from './report-dialogs'

/*
  "/reports/ifrs": the company's IFRS reports, one per financial year, newest
  first, with how many sections are approved. "New report" starts one (empty;
  nothing is copied from last year). Admins and Managers only.
*/

/** The table's columns from md up (header and rows) */
const COLUMNS = 'md:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_9rem_minmax(0,1.5fr)_1.5rem]'

export function IfrsListPage() {
  const { company } = useMe()
  const list = useQuery(ifrsListQueryOptions(company!.id))
  const [creating, setCreating] = useState(false)

  const newButton = (
    <Button className="h-10 rounded-full px-5" onClick={() => setCreating(true)} disabled={!list.data}>
      <FilePlus2 aria-hidden />
      New report
    </Button>
  )

  return (
    <>
      <PageHeader title="IFRS S1 & S2" />
      <PageBody>
        <PageTitle
          title="IFRS S1 & S2"
          info="Sustainability reports in the structure of IFRS S1 and S2, one per financial year. Answer each section's questions, write its text, and approve it. Members can't see these reports."
          actions={newButton}
        />

        {list.isPending ? (
          <Skeleton className="h-40 w-full" aria-label="Loading reports" />
        ) : list.isError ? (
          <p className="text-sm text-destructive">{errorMessage(list.error)}</p>
        ) : list.data.items.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed px-6 py-10">
            <p className="font-medium">No reports yet</p>
            <p className="max-w-prose text-sm text-muted-foreground">
              Start with the financial year you report on. Each section asks a few questions; you then write what the report
              says, and someone approves it.
            </p>
            {newButton}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border">
            <div
              aria-hidden
              className={`hidden gap-4 ${COLUMNS} border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground md:grid`}
            >
              <span>Financial year</span>
              <span>Report</span>
              <span>Sections approved</span>
              <span>Last edited</span>
              <span />
            </div>
            <ul className="divide-y" aria-label="Reports">
              {list.data.items.map((item) => (
                <ReportRow key={item.year} item={item} />
              ))}
            </ul>
          </div>
        )}
      </PageBody>

      {creating && list.data ? (
        <NewReportDialog
          companyId={company!.id}
          financialYearEndMonth={list.data.financialYearEndMonth}
          existingYears={list.data.items.map((item) => item.year)}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  )
}

function ReportRow({ item }: { item: IfrsListItem }) {
  const done = item.sections.approved === item.sections.total
  return (
    <li>
      <Link
        to="/reports/ifrs/$year"
        params={{ year: String(item.year) }}
        className={`grid grid-cols-[minmax(0,1fr)_1.5rem] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none ${COLUMNS}`}
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{reportYearLabel(item)}</span>
          <span className="truncate text-xs text-muted-foreground">{periodText(item.periodStart, item.periodEnd)}</span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground md:hidden" aria-hidden />
        <span className="col-start-1 truncate text-muted-foreground md:col-start-auto md:text-foreground">
          {reportTypeLabel(item.type)}
        </span>
        <span className={done ? 'font-medium text-emerald-700 tabular-nums dark:text-emerald-400' : 'tabular-nums'}>
          {item.sections.approved} of {item.sections.total}
          <span className="md:sr-only"> sections approved</span>
        </span>
        <span className="truncate text-xs text-muted-foreground md:text-sm">
          {item.updatedBy?.name ?? 'A former member'}, {editedWhen(item.updatedAt)}
        </span>
        <ChevronRight className="hidden size-4 text-muted-foreground md:block" aria-hidden />
      </Link>
    </li>
  )
}
