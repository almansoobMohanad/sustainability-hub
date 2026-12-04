import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Label } from '@hub/ui/components/label'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { AI_PROVIDER_NAMES, type AiProviderId } from '@hub/shared/ai'
import { IFRS_AI_LIMITS, type IfrsSection } from '@hub/shared/ifrs'
import { errorMessage } from '@/lib/api'
import { sectionPreviewQueryOptions, useAiDraft } from './queries'

/*
  Before anything is sent to the AI: exactly which facts of the section go to
  whom, and for "Change with AI" what to change. The draft is saved by the
  server, so it isn't lost if the page is closed while it's being written.
*/
export function AiDraftDialog({
  companyId,
  year,
  section,
  provider,
  change,
  hasText,
  beforeSend,
  onClose,
}: {
  companyId: string
  year: number
  section: IfrsSection
  provider: AiProviderId
  /** Change the current text instead of writing a new one */
  change: boolean
  hasText: boolean
  /** Sends the text still waiting in the editor */
  beforeSend: () => Promise<void>
  onClose: () => void
}) {
  const id = useId()
  const [request, setRequest] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const preview = useQuery(sectionPreviewQueryOptions(companyId, year, section.id))
  const draft = useAiDraft(companyId, year)
  const name = AI_PROVIDER_NAMES[provider]
  const facts = preview.data?.facts ?? []
  const ready = preview.isSuccess && !preview.isFetching && (!change || request.trim() !== '')

  async function start() {
    setFailure(null)
    try {
      await beforeSend()
      const report = await draft.mutateAsync({ type: 'draft', sectionId: section.id, ...(change ? { request: request.trim() } : {}) })
      const waiting = report.sections.find((one) => one.id === section.id)?.aiDraft?.waiting
      toast.success(
        waiting ? 'New AI draft ready' : `${section.title} drafted`,
        { description: waiting ? 'Check it, then choose "Use this" or "Keep mine".' : 'Read it and change what needs changing.' },
      )
      onClose()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    // Not closed while it's working: the outcome would be missed
    <Dialog open onOpenChange={(open) => !open && !draft.isPending && onClose()}>
      <DialogContent className="flex max-h-[92svh] flex-col gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{change ? 'Change this text with AI' : `Draft "${section.title}" with AI`}</DialogTitle>
          <DialogDescription>
            {hasText ? "The AI's draft won't replace your text unless you choose it." : 'You check and approve it like any text.'}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-4 grid min-h-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto px-4 pb-1">
          {change ? (
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor={`${id}-request`}>What should change?</Label>
              <Textarea
                id={`${id}-request`}
                value={request}
                onChange={(event) => setRequest(event.target.value)}
                maxLength={IFRS_AI_LIMITS.requestLength}
                placeholder="For example: make it shorter, or put the board's role first"
                className="min-h-20 resize-none"
                disabled={draft.isPending}
                aria-describedby={`${id}-request-limits`}
              />
              <p id={`${id}-request-limits`} className="text-xs text-muted-foreground">
                The AI can change the wording, order and length. It doesn&apos;t add facts that aren&apos;t in your answers,
                calculations or claims that you meet a standard.
              </p>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2">
            <p className="text-sm font-medium">What is sent to {name}</p>
            {preview.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(preview.error)}
              </p>
            ) : preview.isPending ? (
              <Skeleton className="h-40 w-full" />
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-xl border" tabIndex={0} role="region" aria-label={`What is sent to ${name}`}>
                <dl className="divide-y text-sm">
                  {facts.map((fact) => (
                    <div key={fact.id} className="grid grid-cols-1 gap-x-4 gap-y-0.5 px-3 py-2">
                      <dt className="text-muted-foreground">{fact.label}</dt>
                      <dd className="line-clamp-4 wrap-anywhere whitespace-pre-line tabular-nums">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {change ? 'Plus the current text, your request and' : 'Plus'} our writing instructions. We don&apos;t add your
              company&apos;s name or anyone&apos;s details, but your answers are sent as you wrote them.
            </p>
          </div>

          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={onClose} disabled={draft.isPending}>
            Cancel
          </Button>
          <Button className="rounded-full" onClick={() => void start()} disabled={!ready || draft.isPending}>
            {draft.isPending ? 'Writing (up to a minute)...' : change ? 'Send and change' : 'Send and draft'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
