import { useState } from 'react'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { AI_PROVIDER_NAMES, AI_PROVIDER_WARNINGS, type AiProviderId } from '@hub/shared/ai'
import { errorMessage } from '@/lib/api'

/*
  What is sent to an AI provider, and to which one: shown every time AI is
  turned on or a key is saved, and agreed to before anything happens. The API
  stores who agreed, when, and to which version of this text: after a change
  that matters, raise AI_AGREEMENT_VERSION (@hub/shared/ai).
*/

/** How this provider handles what it gets, as far as it's published (checked 2026-12-01; OpenAI 2026-12-04) */
function providerText(provider: AiProviderId, ours: boolean) {
  const name = AI_PROVIDER_NAMES[provider]
  // Our own OpenAI account: its API data controls page. It names no default country, and offers no processing in Malaysia or Singapore.
  if (ours && provider === 'openai') {
    return `${name} doesn't use it to train its models. It keeps it for up to 30 days to check for misuse, then deletes it. It may be processed outside Malaysia.`
  }
  switch (provider) {
    case 'deepinfra':
      return `${name} says it doesn't store what it gets for this AI, or train on it. It doesn't say in which countries it runs.`
    case 'openrouter':
      return `${name} passes it on to a company that runs the AI. We only allow ones that don't store or collect it. Your ${name} account's own privacy settings apply too.`
    default:
      return `${name} handles it under the terms of your company's account, possibly in another country.`
  }
}

export function AgreementDialog({
  provider,
  ours,
  confirmLabel,
  pendingLabel,
  onConfirm,
  onClose,
}: {
  provider: AiProviderId
  /** Our AI (not the company's own key) */
  ours: boolean
  confirmLabel: string
  pendingLabel: string
  /** Does it; an error it throws is shown here, and the dialog stays open */
  onConfirm: () => Promise<void>
  onClose: () => void
}) {
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const name = AI_PROVIDER_NAMES[provider]
  const warning = AI_PROVIDER_WARNINGS[provider]

  async function confirm() {
    setPending(true)
    setFailure(null)
    try {
      await onConfirm()
    } catch (error) {
      setFailure(errorMessage(error))
      setPending(false)
    }
  }

  return (
    // Not closed while it's working: the outcome would be missed
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What is sent to {name}</DialogTitle>
          <DialogDescription>Check that your company allows this before you agree.</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          <li>
            When an Admin or Manager uses AI, the information that text needs is sent to {name}: for example figures,
            answers and parts of documents. Nothing is sent before that.
          </li>
          <li>{providerText(provider, ours)}</li>
          <li>
            We leave out people&apos;s names and emails where we can, but answers and documents can still contain
            personal details.
          </li>
          <li>AI makes mistakes. A person has to check every draft before it&apos;s used.</li>
        </ul>
        {ours ? (
          <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
            Our AI is still being tested. Use it with made-up data only for now.
          </p>
        ) : null}
        {warning ? (
          <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
            {warning}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" className="rounded-full" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button className="rounded-full" onClick={() => void confirm()} disabled={pending}>
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
