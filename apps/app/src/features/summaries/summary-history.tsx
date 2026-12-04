import { useInfiniteQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@hub/ui/components/sheet'
import { Skeleton } from '@hub/ui/components/skeleton'
import { whenText } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { eventText } from './labels'
import { summaryHistoryQueryOptions } from './queries'

/** Who drafted, edited and approved the summary. Loaded only when opened; 20 per page. */
export function SummaryHistory({ companyId, year }: { companyId: string; year: number }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 rounded-full">
          <History aria-hidden />
          History
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle>History of the {year} summary</SheetTitle>
          <SheetDescription>Who did what, newest first.</SheetDescription>
        </SheetHeader>
        <HistoryList companyId={companyId} year={year} />
      </SheetContent>
    </Sheet>
  )
}

function HistoryList({ companyId, year }: { companyId: string; year: number }) {
  const history = useInfiniteQuery(summaryHistoryQueryOptions(companyId, year))
  if (history.isPending) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    )
  }
  if (history.isError) return <p className="p-4 text-sm text-destructive">{errorMessage(history.error)}</p>

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ol className="divide-y">
        {history.data.pages
          .flatMap((page) => page.items)
          .map((event) => (
            <li key={event.id} className="flex flex-col gap-1 px-4 py-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium">{event.actor ?? 'A former member'}</span>
                <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
                  {whenText(event.createdAt, event.createdAt)}
                </time>
              </div>
              <p className="text-muted-foreground">{eventText(event)}</p>
            </li>
          ))}
      </ol>
      {history.hasNextPage ? (
        <div className="p-4">
          <Button
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? 'Loading...' : 'Show older'}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
