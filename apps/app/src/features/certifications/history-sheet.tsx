import { useInfiniteQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@hub/ui/components/sheet'
import { Skeleton } from '@hub/ui/components/skeleton'
import { FILE_KIND_LABELS } from '@hub/shared/certifications'
import { whenText } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { FIELD_LABELS, assessmentName, listText } from './format'
import { certificationHistoryQueryOptions, type CertificationEvent } from './queries'

/*
  Who added, changed, archived or deleted which assessment or document, newest
  first (the whole company's, in pages of 20). Loaded only when opened.
*/

function eventText(event: CertificationEvent) {
  const { details } = event
  const name = assessmentName(details)
  const file = details.fileName ? `${details.fileName} (${details.kind ? FILE_KIND_LABELS[details.kind].toLowerCase() : 'document'})` : 'a document'
  switch (event.action) {
    case 'created':
      return `added the ${name}`
    case 'updated':
      return `changed the ${listText((details.changed ?? []).map((field) => FIELD_LABELS[field] ?? field))} of the ${name}`
    case 'archived':
      return `archived the ${name}`
    case 'restored':
      return `restored the ${name}`
    case 'deleted':
      return `deleted the ${name}${details.files ? ` and its ${details.files === 1 ? 'document' : `${details.files} documents`}` : ''}`
    case 'file_added':
      return `uploaded ${file} to the ${name}`
    case 'file_removed':
      return `removed ${file} from the ${name}`
    default:
      return `changed the ${name}`
  }
}

export function CertificationHistorySheet({ companyId }: { companyId: string }) {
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
          <SheetTitle>History of COSIRI documents</SheetTitle>
          <SheetDescription>Who added, changed or removed what, newest first.</SheetDescription>
        </SheetHeader>
        <HistoryList companyId={companyId} />
      </SheetContent>
    </Sheet>
  )
}

function HistoryList({ companyId }: { companyId: string }) {
  const history = useInfiniteQuery(certificationHistoryQueryOptions(companyId))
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
        {items.map((event) => (
          <li key={event.id} className="flex flex-col gap-1 px-4 py-3">
            <p className="text-sm [overflow-wrap:anywhere]">
              <span className="font-medium">{event.actor?.name ?? 'A former member'}</span> {eventText(event)}
            </p>
            <time dateTime={event.createdAt} className="text-xs text-muted-foreground">
              {whenText(event.createdAt, event.createdAt)}
            </time>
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
