import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { AI_PROVIDER_NAMES, type AiProviderId } from '@hub/shared/ai'
import {
  SUMMARY_LANGUAGES,
  SUMMARY_LANGUAGE_NAMES,
  SUMMARY_LIMITS,
  type SummaryLanguage,
} from '@hub/shared/summaries'
import { errorMessage } from '@/lib/api'
import { summaryPreviewQueryOptions, useChangeSummary, type Summary } from './queries'

/*
  Before anything is sent to the AI: the language (a new draft) or what to
  change, and exactly which facts go to whom. The draft is saved by the server,
  so it isn't lost if the page is closed while it's being written.
*/
export function DraftDialog({
  companyId,
  year,
  provider,
  summary,
  change,
  onClose,
}: {
  companyId: string
  year: number
  provider: AiProviderId
  /** The current text, if there is one */
  summary: Summary | null
  /** Change the current text instead of writing a new one */
  change: boolean
  onClose: () => void
}) {
  const id = useId()
  const [chosen, setChosen] = useState<SummaryLanguage>(summary?.language ?? 'en')
  const language = change && summary ? summary.language : chosen
  const [request, setRequest] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const preview = useQuery(summaryPreviewQueryOptions(companyId, year, language))
  const draft = useChangeSummary(companyId, year)
  const name = AI_PROVIDER_NAMES[provider]
  const facts = preview.data?.facts ?? []
  const ready = preview.isSuccess && !preview.isFetching && facts.length > 0 && (!change || request.trim() !== '')

  async function start() {
    setFailure(null)
    try {
      await draft.mutateAsync({ type: 'draft', language, ...(change ? { request: request.trim() } : {}) })
      toast.success(
        summary ? 'New draft ready' : 'Draft ready to review',
        summary ? { description: 'Your text is still there. Choose which one to keep.' } : undefined,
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
          <DialogTitle>{change ? 'Change this text with AI' : `Draft a summary of ${year} with AI`}</DialogTitle>
          <DialogDescription>
            {summary ? "The AI's draft won't replace your text unless you choose it." : 'You review it before Members see it.'}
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
                maxLength={SUMMARY_LIMITS.requestLength}
                placeholder="For example: make it shorter"
                className="min-h-20 resize-none"
                disabled={draft.isPending}
                aria-describedby={`${id}-request-limits`}
              />
              <p id={`${id}-request-limits`} className="text-xs text-muted-foreground">
                The AI can change the wording, order and length. It doesn&apos;t add reasons, new calculations or claims that
                you meet a standard.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2">
              <Label htmlFor={`${id}-language`}>Language</Label>
              <Select
                value={chosen}
                onValueChange={(value) => setChosen(value as SummaryLanguage)}
                disabled={draft.isPending}
              >
                <SelectTrigger id={`${id}-language`} className="w-full data-[size=default]:h-10 sm:max-w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUMMARY_LANGUAGES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {SUMMARY_LANGUAGE_NAMES[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2">
            <p className="text-sm font-medium">What is sent to {name}</p>
            {preview.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage(preview.error)}
              </p>
            ) : preview.isPending ? (
              <Skeleton className="h-40 w-full" />
            ) : facts.length === 0 ? (
              <p className="text-sm text-muted-foreground">There are no verified entries for {year} any more.</p>
            ) : (
              <div className="max-h-60 overflow-y-auto rounded-xl border" tabIndex={0} role="region" aria-label={`What is sent to ${name}`}>
                <dl className="divide-y text-sm">
                  {facts.map((fact) => (
                    <div key={fact.id} className="grid grid-cols-1 gap-x-4 px-3 py-1.5 sm:grid-cols-[1fr_auto]">
                      <dt className="text-muted-foreground">{fact.label}</dt>
                      <dd className="wrap-anywhere tabular-nums sm:max-w-60 sm:text-right">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {change ? 'Plus the current text, your request and' : 'Plus'} our writing instructions. We don&apos;t add your
              company&apos;s name or anyone&apos;s details.
            </p>
            {provider === 'deepinfra' ? (
              <p className="text-sm text-amber-800 dark:text-amber-200">
                Our AI is still being tested. Use it with made-up data only for now.
              </p>
            ) : null}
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
