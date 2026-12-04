import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, CircleCheck, RotateCcw, Sparkles, UserRound, WandSparkles } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import {
  answerKey,
  approvalProblem,
  askedQuestions,
  hasAnswers,
  type IfrsAnswer,
  type IfrsAnswers,
  type IfrsSection,
  type IfrsSectionStatus,
} from '@hub/shared/ifrs'
import { InfoTip } from '@/components/info-tip'
import { editedWhen } from '@/features/reports/time'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { AiDraftDialog } from './ai-draft-dialog'
import { IfrsQuestion } from './ifrs-question'
import { reportKey, sectionRow, useApproveSection, useAssignSection, type IfrsReport } from './queries'
import { DraftedNote, EmissionFigures, WaitingDraft } from './section-ai'
import { SectionStatusPill } from './section-status-pill'
import { SectionText } from './section-text'

/*
  One section of a report: who owns it, its approval, its questions and its
  text. Keyed by section in the page, so switching sections starts fresh (the
  text sends what's waiting first).

  Approving sends everything still waiting (answers and text), then approves
  the section's version as saved: the API refuses it if someone else changed
  the section in between, so nobody approves what they haven't seen.

  With AI on: "Draft with AI" once a question is answered (the greenhouse gas
  section also from verified entries alone), "Change with AI" once there is
  text. A waiting draft must be used or dropped before approving.
*/

const NOBODY = 'nobody'

type Props = {
  companyId: string
  me: { id: string; name: string }
  report: IfrsReport
  section: IfrsSection
  status: IfrsSectionStatus
  answers: IfrsAnswers
  previous: IfrsSection | null
  next: IfrsSection | null
  onChange: (key: string, answer: IfrsAnswer | null) => void
  onDiscard: (key: string) => void
  onBlur: () => void
  /** Sends the answers waiting in the autosave */
  flushAnswers: () => Promise<void>
}

export function SectionPanel({
  companyId,
  me,
  report,
  section,
  status,
  answers,
  previous,
  next,
  onChange,
  onDiscard,
  onBlur,
  flushAnswers,
}: Props) {
  const queryClient = useQueryClient()
  const row = sectionRow(report, section.id)
  const asked = askedQuestions(section, { setup: report, answers })
  const textFlush = useRef<(() => Promise<void>) | null>(null)
  const assign = useAssignSection(companyId, report.year)
  const approve = useApproveSection(companyId, report.year)
  const waiting = row.aiDraft?.waiting ? row.aiDraft : null
  const problem = waiting
    ? 'Use the new AI draft or keep your text first.'
    : approvalProblem(section, { setup: report, answers }, row)
  const [aiDialog, setAiDialog] = useState<'draft' | 'change' | null>(null)
  const emissions = section.id === 'emissions'
  const canDraft = hasAnswers(section, { setup: report, answers }) || (emissions && report.figures.verified > 0)
  const hasText = row.text.trim() !== ''

  async function flushAll() {
    await flushAnswers()
    await textFlush.current?.()
  }

  async function openAi(kind: 'draft' | 'change') {
    try {
      // The preview shows what would be sent: the answers as saved
      await flushAll()
      setAiDialog(kind)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : errorMessage(error))
    }
  }

  async function setOwner(userId: string | null) {
    try {
      await assign.mutateAsync({ sectionId: section.id, userId })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  async function approveSection() {
    try {
      await flushAnswers()
      await textFlush.current?.()
      // The version as saved just now (the autosaves keep the cached report up to date)
      const saved = queryClient.getQueryData<IfrsReport>(reportKey(companyId, report.year))
      const version = saved ? sectionRow(saved, section.id).version : row.version
      await approve.mutateAsync({ sectionId: section.id, version })
      toast.success(`${section.title} approved`)
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'section_changed') {
        toast.error('Someone else changed this section meanwhile', { description: 'Check it again, then approve it.' })
        void queryClient.invalidateQueries({ queryKey: reportKey(companyId, report.year), exact: true })
      } else {
        // A network failure gets the usual hint; anything else (e.g. a text conflict waiting for a choice) its own message
        const description = error instanceof TypeError || !(error instanceof Error) ? errorMessage(error) : error.message
        toast.error("Couldn't approve it", { description })
      }
    }
  }

  const ownerId = row.assignee?.id ?? NOBODY
  return (
    <article aria-labelledby={`section-${section.id}`} className="flex min-w-0 flex-col gap-5">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-1.5">
            <h3 id={`section-${section.id}`} className="text-xl font-semibold tracking-tight">
              {section.title}
            </h3>
            <InfoTip label={`About ${section.title.toLowerCase()}`}>
              <span className="block">{section.info}</span>
              <span className="mt-1 block text-muted-foreground">Paragraphs: {section.refs.join(', ')}</span>
            </InfoTip>
          </div>
          <SectionStatusPill status={status} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <UserRound className="size-4" aria-hidden />
            Owner
          </span>
          <Select value={ownerId} onValueChange={(value) => void setOwner(value === NOBODY ? null : value)}>
            <SelectTrigger aria-label={`Owner of ${section.title}`} className="h-9 min-w-40 rounded-full" disabled={assign.isPending}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Nobody yet</SelectItem>
              {report.people.map((person) => (
                <SelectItem key={person.id} value={person.id}>
                  {person.name}
                  {person.id === me.id ? ' (you)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ownerId !== me.id ? (
            <Button variant="ghost" size="sm" className="h-9 rounded-full" disabled={assign.isPending} onClick={() => void setOwner(me.id)}>
              Assign to me
            </Button>
          ) : null}
        </div>

        <Approval
          status={status}
          row={row}
          problem={problem}
          busy={approve.isPending}
          onApprove={() => void approveSection()}
        />
      </header>

      <div className="divide-y border-y">
        {asked.map((question) => (
          <IfrsQuestion
            key={question.key}
            question={question}
            answerKey={answerKey(section.id, question.key)}
            answer={answers[answerKey(section.id, question.key)]}
            onChange={onChange}
            onDiscard={onDiscard}
            onBlur={onBlur}
          />
        ))}
      </div>

      {emissions ? <EmissionFigures report={report} changed={row.figuresChanged} /> : null}

      {waiting ? (
        <WaitingDraft
          key={waiting.draftedAt}
          companyId={companyId}
          report={report}
          sectionId={section.id}
          draft={waiting}
          hasText={hasText}
          beforeUse={async () => {
            await textFlush.current?.()
          }}
        />
      ) : row.aiDraft ? (
        <DraftedNote companyId={companyId} year={report.year} sectionId={section.id} draft={row.aiDraft} />
      ) : null}

      <SectionText
        // A text the AI put in (a new draft, or "Use this") starts the editor afresh; own saves don't
        key={`${section.id}:${row.aiDraft ? `${row.aiDraft.draftedAt}:${row.aiDraft.waiting}` : ''}`}
        companyId={companyId}
        year={report.year}
        row={row}
        flushRef={textFlush}
        actions={
          report.aiProvider ? (
            <AiButtons
              canDraft={canDraft}
              hasText={hasText}
              waiting={Boolean(waiting)}
              onDraft={() => void openAi('draft')}
              onChange={() => void openAi('change')}
            />
          ) : null
        }
      />

      {aiDialog && report.aiProvider ? (
        <AiDraftDialog
          companyId={companyId}
          year={report.year}
          section={section}
          provider={report.aiProvider}
          change={aiDialog === 'change'}
          hasText={hasText}
          beforeSend={flushAll}
          onClose={() => setAiDialog(null)}
        />
      ) : null}

      <nav aria-label="Other sections" className="flex flex-wrap justify-between gap-2 border-t pt-4">
        {previous ? (
          <Button asChild variant="ghost" className="rounded-full">
            <Link to="/reports/ifrs/$year" params={{ year: String(report.year) }} search={{ section: previous.id }}>
              <ChevronLeft aria-hidden />
              {previous.title}
            </Link>
          </Button>
        ) : (
          <span />
        )}
        {next ? (
          <Button asChild variant="outline" className="rounded-full">
            <Link to="/reports/ifrs/$year" params={{ year: String(report.year) }} search={{ section: next.id }}>
              {next.title}
              <ChevronRight aria-hidden />
            </Link>
          </Button>
        ) : null}
      </nav>
    </article>
  )
}

function AiButtons({
  canDraft,
  hasText,
  waiting,
  onDraft,
  onChange,
}: {
  canDraft: boolean
  hasText: boolean
  waiting: boolean
  onDraft: () => void
  onChange: () => void
}) {
  // A waiting draft is shown above with its own buttons
  if (waiting) return null
  return (
    <>
      {canDraft ? (
        <Button variant="outline" size="sm" className="h-8 rounded-full" onClick={onDraft}>
          <Sparkles aria-hidden />
          {hasText ? 'New AI draft' : 'Draft with AI'}
        </Button>
      ) : (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Sparkles className="size-3.5" aria-hidden />
          Answer a question to draft with AI
        </span>
      )}
      {hasText ? (
        <Button variant="outline" size="sm" className="h-8 rounded-full" onClick={onChange}>
          <WandSparkles aria-hidden />
          Change with AI
        </Button>
      ) : null}
    </>
  )
}

function Approval({
  status,
  row,
  problem,
  busy,
  onApprove,
}: {
  status: IfrsSectionStatus
  row: ReturnType<typeof sectionRow>
  problem: string | null
  busy: boolean
  onApprove: () => void
}) {
  const by = row.approvedBy?.name ?? 'a former member'
  if (status === 'approved') {
    return (
      <p className="flex items-center gap-1.5 text-sm text-emerald-800 dark:text-emerald-300">
        <CircleCheck className="size-4" strokeWidth={2.5} aria-hidden />
        Approved by {by}, {editedWhen(row.approvedAt!)}
      </p>
    )
  }
  const button = (
    <Button className="h-9 rounded-full px-4" disabled={Boolean(problem) || busy} onClick={onApprove}>
      <CircleCheck aria-hidden />
      {busy ? 'Approving...' : status === 'check_again' ? 'Approve again' : 'Approve'}
    </Button>
  )
  if (status === 'check_again') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
        <span className="flex items-start gap-2">
          <RotateCcw className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <span>
            {row.figuresChanged.length > 0
              ? `The figures changed since ${by} approved it ${editedWhen(row.approvedAt!)}. Check the text against them, then approve it again.`
              : `Changed since ${by} approved it ${editedWhen(row.approvedAt!)}. Check the answers and the text, then approve it again.`}
            {problem ? <span className="block text-xs">{problem}</span> : null}
          </span>
        </span>
        {button}
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      {button}
      {problem ? <span className="text-sm text-muted-foreground">{problem}</span> : null}
    </div>
  )
}
