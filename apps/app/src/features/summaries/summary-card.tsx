import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Copy, Pencil, RefreshCw, Sparkles } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Card, CardContent, CardHeader, CardTitle } from '@hub/ui/components/card'
import { toast } from '@hub/ui/components/sonner'
import { cn } from '@hub/ui/lib/utils'
import { can, type Role } from '@hub/shared/permissions'
import { SUMMARY_LANGUAGE_NAMES, type SummaryStatus } from '@hub/shared/summaries'
import { InfoTip } from '@/components/info-tip'
import { editedWhen } from '@/features/reports/time'
import { errorMessage } from '@/lib/api'
import { DraftDialog } from './draft-dialog'
import { EditForm } from './edit-form'
import { SUMMARY_STATUS_STYLE, plainText } from './labels'
import { useChangeSummary, writtenSummaryQueryOptions, type Summary, type SummaryPage } from './queries'
import { SummaryHistory } from './summary-history'
import { SummaryText } from './summary-text'

/*
  The written emissions summary on the dashboard.
  - Admins and Managers see it when AI is on, or when there's already one
    (which they can still edit and approve with AI off).
  - Members only see an approved one, as plain text.
  - Otherwise it isn't there at all, e.g. where AI was never set up.
*/
export function SummaryCard({ companyId, year, role }: { companyId: string; year: number; role: Role | null }) {
  const query = useQuery(writtenSummaryQueryOptions(companyId, year))
  const canChange = can(role, 'reports', 'update')

  // Nothing while it loads: usually there's nothing to show, and the page would jump
  if (query.isPending) return null
  if (query.isError) {
    return canChange ? (
      <p role="alert" className="text-sm text-destructive">
        The written summary couldn&apos;t be loaded. {errorMessage(query.error)}
      </p>
    ) : null
  }
  const page = query.data
  if (!canChange) return page.summary ? <ReadOnlyCard page={page} summary={page.summary} /> : null
  if (!page.summary && !page.aiProvider) return null
  return <ReviewCard companyId={companyId} page={page} />
}

function Frame({ title, info, side, children }: { title: string; info: string; side?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="flex items-center gap-1">
          <CardTitle>{title}</CardTitle>
          <InfoTip label="About the written summary">{info}</InfoTip>
        </span>
        {side}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  )
}

function ReadOnlyCard({ page, summary }: { page: SummaryPage; summary: Summary }) {
  return (
    <Frame
      title={`Emissions summary ${page.year}`}
      info="Written from verified entries and approved by an Admin or Manager. Figures are rounded, so they may not add up exactly."
    >
      <SummaryText text={summary} />
      <EntriesNote page={page} />
    </Frame>
  )
}

function StatusPill({ status }: { status: SummaryStatus }) {
  const { label, icon: Icon, pill, iconClass } = SUMMARY_STATUS_STYLE[status]
  return (
    <span
      className={cn(
        'inline-flex h-6 w-fit shrink-0 items-center gap-1 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        pill,
      )}
    >
      <Icon className={cn('size-3.5', iconClass)} strokeWidth={2.5} aria-hidden />
      {label}
    </span>
  )
}

function ReviewCard({ companyId, page }: { companyId: string; page: SummaryPage }) {
  const { year, summary, proposal, aiProvider } = page
  const [dialog, setDialog] = useState<'draft' | 'change' | null>(null)
  const [editing, setEditing] = useState(false)

  return (
    <Frame
      title={`Emissions summary ${year}`}
      info="AI can write it from your verified entries. The app calculates every green figure. Figures are rounded, so they may not add up exactly. Members only see it once it's approved."
      side={
        summary ? (
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={summary.status} />
            <span className="text-sm text-muted-foreground">{SUMMARY_LANGUAGE_NAMES[summary.language]}</span>
            <SummaryHistory companyId={companyId} year={year} />
          </div>
        ) : null
      }
    >
      {/* Editing comes first: a draft someone else asks for must not close the form and lose the text in it */}
      {summary && editing ? (
        <EditForm companyId={companyId} year={year} summary={summary} onDone={() => setEditing(false)} />
      ) : summary && proposal ? (
        <ChooseDraft companyId={companyId} page={page} summary={summary} proposal={proposal} />
      ) : summary ? (
        <Review
          // New text, new ticks
          key={summary.version}
          companyId={companyId}
          page={page}
          summary={summary}
          onEdit={() => setEditing(true)}
          onAi={setDialog}
        />
      ) : page.verifiedEntries === 0 ? (
        <NoVerifiedEntries page={page} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Let AI write a short summary of {year} from your verified entries. You review it before Members see it.
          </p>
          <EntriesNote page={page} />
          <Button className="w-fit rounded-full" onClick={() => setDialog('draft')}>
            <Sparkles data-icon="inline-start" aria-hidden />
            Draft with AI
          </Button>
        </>
      )}

      {dialog && aiProvider ? (
        <DraftDialog
          companyId={companyId}
          year={year}
          provider={aiProvider}
          summary={summary}
          change={dialog === 'change'}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </Frame>
  )
}

const entries = (count: number) => `${count.toLocaleString('en')} ${count === 1 ? 'entry' : 'entries'}`

/** Why its figures can differ from the dashboard's totals, which also count pending entries */
function EntriesNote({ page: { year, pendingEntries } }: { page: SummaryPage }) {
  return (
    <p className="text-sm text-muted-foreground">
      Verified entries only
      {pendingEntries > 0 ? (
        <>
          {' · '}
          <Link
            to="/emissions"
            search={{ year, status: 'pending' }}
            className="font-medium text-foreground underline underline-offset-4"
          >
            {entries(pendingEntries)} pending
          </Link>{' '}
          left out
        </>
      ) : null}
    </p>
  )
}

function NoVerifiedEntries({ page: { year, pendingEntries } }: { page: SummaryPage }) {
  return (
    <>
      <p className="text-sm text-muted-foreground">
        AI can write a summary of {year} once there are verified entries
        {pendingEntries > 0 ? `. ${entries(pendingEntries)} ${pendingEntries === 1 ? 'is' : 'are'} waiting for verification.` : '.'}
      </p>
      {pendingEntries > 0 ? (
        <Button asChild variant="outline" size="sm" className="w-fit rounded-full">
          <Link to="/emissions" search={{ year, status: 'pending' }}>
            Review pending entries
          </Link>
        </Button>
      ) : null}
    </>
  )
}

function Review({
  companyId,
  page,
  summary,
  onEdit,
  onAi,
}: {
  companyId: string
  page: SummaryPage
  summary: Summary
  onEdit: () => void
  onAi: (what: 'draft' | 'change') => void
}) {
  const { year, aiProvider } = page
  const { status, version, highlights } = summary
  const change = useChangeSummary(companyId, year)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const open = highlights.filter((highlight) => !ticked.has(highlight.key)).length
  const hasEntries = page.verifiedEntries > 0

  async function run(what: Parameters<typeof change.mutateAsync>[0], done: string) {
    try {
      await change.mutateAsync(what)
      toast.success(done)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(plainText(summary.paragraphs, summary.facts))
      toast.success('Summary copied')
    } catch {
      toast.error("Couldn't copy it. Select the text and copy it yourself.")
    }
  }

  return (
    <>
      {status === 'check_again' ? (
        <div className="flex flex-col gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset sm:flex-row sm:items-center dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
          <p className="flex-1">
            {hasEntries
              ? 'The figures have changed since this was written. Members can’t see it until it’s updated and approved.'
              : `There are no verified entries for ${year} any more, so this summary can't be approved.`}
          </p>
          {hasEntries ? (
            <Button
              size="sm"
              className="w-fit rounded-full"
              disabled={change.isPending}
              onClick={() => void run({ type: 'figures', version }, 'Figures updated')}
            >
              <RefreshCw data-icon="inline-start" aria-hidden />
              Update figures
            </Button>
          ) : null}
        </div>
      ) : null}

      <SummaryText
        text={summary}
        review={
          status === 'to_review'
            ? {
                ticked,
                onTick: (key, checked) =>
                  setTicked((before) => {
                    const next = new Set(before)
                    if (checked) next.add(key)
                    else next.delete(key)
                    return next
                  }),
              }
            : // An approved text's points were all checked when it was approved
              status === 'approved'
              ? undefined
              : {}
        }
      />

      <div className="flex flex-col gap-1">
        <EntriesNote page={page} />
        <p className="text-sm text-muted-foreground">
          {status === 'approved' && summary.approvedAt
            ? `Approved by ${summary.approvedBy ?? 'a former member'}, ${editedWhen(summary.approvedAt)}`
            : `Last changed by ${summary.updatedBy ?? 'a former member'}, ${editedWhen(summary.updatedAt)}`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {status === 'to_review' ? (
          <Button
            className="rounded-full"
            disabled={open > 0 || change.isPending}
            aria-describedby={open > 0 ? 'summary-open-points' : undefined}
            onClick={() => void run({ type: 'approve', version, confirmed: [...ticked] }, 'Summary approved')}
          >
            Approve
          </Button>
        ) : null}
        <Button variant="outline" className="rounded-full" disabled={change.isPending} onClick={onEdit}>
          <Pencil data-icon="inline-start" aria-hidden />
          Edit
        </Button>
        {aiProvider && hasEntries ? (
          <>
            <Button variant="outline" className="rounded-full" disabled={change.isPending} onClick={() => onAi('change')}>
              <Sparkles data-icon="inline-start" aria-hidden />
              Change with AI
            </Button>
            <Button variant="outline" className="rounded-full" disabled={change.isPending} onClick={() => onAi('draft')}>
              New draft
            </Button>
          </>
        ) : null}
        <Button variant="ghost" className="rounded-full" onClick={() => void copy()}>
          <Copy data-icon="inline-start" aria-hidden />
          Copy
        </Button>
      </div>
      {status === 'to_review' && open > 0 ? (
        <p id="summary-open-points" className="text-sm text-amber-800 dark:text-amber-200">
          {open === 1 ? 'Fix or check the highlighted point' : `Fix or check the ${open} highlighted points`} before
          approving.
        </p>
      ) : null}
    </>
  )
}

/** A new AI draft next to the current text: nothing changes until someone chooses */
function ChooseDraft({
  companyId,
  page: { year },
  summary,
  proposal,
}: {
  companyId: string
  page: SummaryPage
  summary: Summary
  proposal: NonNullable<SummaryPage['proposal']>
}) {
  const change = useChangeSummary(companyId, year)

  async function choose(type: 'use' | 'decline') {
    try {
      await change.mutateAsync({ type, version: summary.version })
      toast.success(
        type === 'use' ? 'New draft in use' : 'Your text is unchanged',
        type === 'use' ? { description: 'It needs a review before Members see it.' } : undefined,
      )
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const sides = [
    {
      title: `New draft (${SUMMARY_LANGUAGE_NAMES[proposal.language]})`,
      text: proposal,
      button: (
        <Button className="w-fit rounded-full" disabled={change.isPending} onClick={() => void choose('use')}>
          Use this
        </Button>
      ),
    },
    {
      title: `Your text (${SUMMARY_LANGUAGE_NAMES[summary.language]})`,
      text: summary,
      button: (
        <Button
          variant="outline"
          className="w-fit rounded-full"
          disabled={change.isPending}
          onClick={() => void choose('decline')}
        >
          Keep mine
        </Button>
      ),
    },
  ]
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-0 lg:divide-x">
      {sides.map(({ title, text, button }, index) => (
        <section
          key={title}
          aria-label={title}
          className={cn('flex min-w-0 flex-col gap-4', index === 0 ? 'lg:pr-6' : 'border-t pt-6 lg:border-t-0 lg:pt-0 lg:pl-6')}
        >
          <h3 className="text-sm font-semibold">{title}</h3>
          <div className="flex-1">
            <SummaryText text={text} review={{}} />
          </div>
          {button}
        </section>
      ))}
    </div>
  )
}
