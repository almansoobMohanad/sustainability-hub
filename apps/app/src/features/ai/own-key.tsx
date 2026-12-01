import { useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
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
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import {
  AI_LIMITS,
  AI_PROVIDER_NAMES,
  AI_PROVIDER_WARNINGS,
  OWN_KEY_PROVIDERS,
  parseApiKey,
  type OwnKeyProvider,
} from '@hub/shared/ai'
import { InfoTip } from '@/components/info-tip'
import { errorMessage } from '@/lib/api'
import { AgreementDialog } from './agreement-dialog'
import {
  useRemoveAiKey,
  useSaveAiKey,
  useTestAiKey,
  useUpdateAiSettings,
  type AiSettings,
  type NewKey,
  type OwnModel,
} from './queries'

/*
  The company's own API key (Admins only): add, test, replace or remove it, and
  choose its model and monthly limit. A key is tested before it's saved, and
  can't be seen again afterwards.
*/

type Own = NonNullable<AiSettings['own']>

const modelLabel = (model: OwnModel) => (model.tested ? model.label : `${model.label} (not tested yet)`)

export function OwnKey({ companyId, own, inUse }: { companyId: string; own: Own; inUse: boolean }) {
  const [replacing, setReplacing] = useState(false)
  const { key } = own

  if (own.models.length === 0) {
    return <p className="text-sm text-muted-foreground">No AI models are available for own keys yet.</p>
  }
  if (!key || replacing) {
    return (
      <KeyForm
        companyId={companyId}
        models={own.models}
        onSaved={() => setReplacing(false)}
        onCancel={key ? () => setReplacing(false) : undefined}
      />
    )
  }
  return (
    <div className="flex flex-col gap-5">
      <SavedKey
        companyId={companyId}
        provider={key.provider}
        details={key.details}
        inUse={inUse}
        onReplace={() => setReplacing(true)}
      />
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <ModelSetting companyId={companyId} provider={key.provider} own={own} />
        {/* A new saved limit starts the field again */}
        <LimitSetting key={own.monthlyLimitUsd} companyId={companyId} saved={own.monthlyLimitUsd} />
      </div>
    </div>
  )
}

function KeyForm({
  companyId,
  models,
  onSaved,
  onCancel,
}: {
  companyId: string
  models: OwnModel[]
  onSaved: () => void
  onCancel?: () => void
}) {
  const save = useSaveAiKey(companyId)
  const providers = OWN_KEY_PROVIDERS.filter((id) => models.some((model) => model.provider === id))
  const [provider, setProvider] = useState<OwnKeyProvider>(providers[0])
  const offered = models.filter((model) => model.provider === provider)
  const [modelChoice, setModelChoice] = useState<string | null>(null)
  const model = offered.find((option) => option.id === modelChoice) ?? offered[0]
  const [apiKey, setApiKey] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<NewKey | null>(null)
  const warning = AI_PROVIDER_WARNINGS[provider]

  function submit(event: FormEvent) {
    event.preventDefault()
    const parsed = parseApiKey(apiKey)
    if (!parsed.ok) {
      setKeyError(parsed.message)
      return
    }
    setKeyError(null)
    setConfirming({ provider, model: model.id, apiKey: parsed.key })
  }

  return (
    <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="grid grid-cols-1 content-start gap-2">
        <Label htmlFor="ai-provider">Provider</Label>
        <Select
          value={provider}
          onValueChange={(value) => {
            setProvider(value as OwnKeyProvider)
            // A key belongs to one provider: never send it to another by mistake
            setApiKey('')
            setKeyError(null)
          }}
        >
          <SelectTrigger id="ai-provider" className="w-full data-[size=default]:h-10">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {providers.map((id) => (
              <SelectItem key={id} value={id}>
                {AI_PROVIDER_NAMES[id]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-1 content-start gap-2">
        <Label htmlFor="ai-model">Model</Label>
        <Select value={model.id} onValueChange={setModelChoice}>
          <SelectTrigger id="ai-model" className="w-full data-[size=default]:h-10">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {offered.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {modelLabel(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-1 content-start gap-2 sm:col-span-2">
        <span className="flex items-center gap-1">
          <Label htmlFor="ai-key">API key</Label>
          <InfoTip label="About the API key">
            It&apos;s tested with one tiny request and only saved if it works. It&apos;s stored encrypted and can&apos;t be
            shown again. If your provider lets you, create a separate key for this app with its own spending limit.
          </InfoTip>
        </span>
        <Input
          id="ai-key"
          type="password"
          // Not a sign-in password: browsers and password managers shouldn't save it
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          spellCheck={false}
          className="h-10 font-mono"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          aria-invalid={Boolean(keyError)}
          aria-describedby={keyError ? 'ai-key-error' : warning ? 'ai-key-warning' : undefined}
        />
        {keyError ? (
          <p id="ai-key-error" className="text-sm text-destructive">
            {keyError}
          </p>
        ) : null}
        {warning ? (
          <p id="ai-key-warning" className="text-sm text-amber-800 dark:text-amber-200">
            {warning}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button type="submit" className="h-10 rounded-full px-5">
          Test and save
        </Button>
        {onCancel ? (
          <Button type="button" variant="outline" className="h-10 rounded-full px-5" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>

      {confirming ? (
        <AgreementDialog
          provider={confirming.provider}
          ours={false}
          confirmLabel="Agree, test and save"
          pendingLabel="Testing (up to a minute)..."
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await save.mutateAsync(confirming)
            setApiKey('')
            setConfirming(null)
            toast.success('API key saved', { description: 'The test worked, and AI now uses this key.' })
            onSaved()
          }}
        />
      ) : null}
    </form>
  )
}

function SavedKey({
  companyId,
  provider,
  details,
  inUse,
  onReplace,
}: {
  companyId: string
  provider: OwnKeyProvider
  details: NonNullable<Own['key']>['details']
  inUse: boolean
  onReplace: () => void
}) {
  const test = useTestAiKey(companyId)
  const remove = useRemoveAiKey(companyId)
  const [removing, setRemoving] = useState(false)
  const name = AI_PROVIDER_NAMES[provider]

  async function runTest() {
    try {
      await test.mutateAsync()
      toast.success('The API key works')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  async function removeKey() {
    try {
      await remove.mutateAsync()
      toast.success('API key removed', inUse ? { description: 'AI is off now.' } : undefined)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 text-sm">
          <p className="font-medium">
            {name}{' '}
            {details ? (
              <span className="font-mono font-normal text-muted-foreground">
                <span aria-hidden>••••</span>
                <span className="sr-only">key ending in </span>
                {details.lastFour}
              </span>
            ) : null}
          </p>
          {details ? (
            <p className="truncate text-xs text-muted-foreground">
              Added {details.addedBy ? `by ${details.addedBy} ` : ''}on{' '}
              {new Date(details.addedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => void runTest()} disabled={test.isPending}>
          {test.isPending ? 'Testing...' : 'Test'}
        </Button>
        <Button variant="outline" size="sm" className="rounded-full" onClick={onReplace}>
          Replace
        </Button>
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => setRemoving(true)} disabled={remove.isPending}>
          Remove
        </Button>
      </div>

      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this {name} key?</AlertDialogTitle>
            <AlertDialogDescription>
              {inUse ? 'AI will be off until you turn it on again. ' : ''}
              The key is deleted here but keeps working at {name}. If it may have leaked, delete it there too.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-full">Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" className="rounded-full" onClick={() => void removeKey()}>
              Remove key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** Saved as soon as it's chosen. Same provider, so nobody new gets the data. */
function ModelSetting({ companyId, provider, own }: { companyId: string; provider: OwnKeyProvider; own: Own }) {
  const update = useUpdateAiSettings(companyId)
  const offered = own.models.filter((model) => model.provider === provider)
  const current = offered.find((model) => model.id === own.model)

  async function choose(model: string) {
    try {
      await update.mutateAsync({ model })
      toast.success('Model saved')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <div className="grid grid-cols-1 content-start gap-2">
      {/* As tall as the limit's label with its (i), so the two fields line up */}
      <span className="flex min-h-6 items-center">
        <Label htmlFor="ai-saved-model">Model</Label>
      </span>
      <Select value={current?.id ?? ''} onValueChange={(value) => void choose(value)} disabled={update.isPending}>
        <SelectTrigger id="ai-saved-model" className="w-full data-[size=default]:h-10">
          <SelectValue placeholder="Choose a model" />
        </SelectTrigger>
        <SelectContent>
          {offered.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {modelLabel(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {current ? null : (
        <p className="text-sm text-amber-800 dark:text-amber-200">
          The model you used isn&apos;t available any more. Choose another one.
        </p>
      )}
    </div>
  )
}

function LimitSetting({ companyId, saved }: { companyId: string; saved: number | null }) {
  const update = useUpdateAiSettings(companyId)
  const savedText = saved === null ? '' : String(saved)
  const [text, setText] = useState(savedText)
  const [problem, setProblem] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const value = text.trim()
    const amount = Number(value)
    const { minMonthlyUsd, maxMonthlyUsd } = AI_LIMITS
    if (value !== '' && (!/^\d+(\.\d{1,2})?$/.test(value) || amount < minMonthlyUsd || amount > maxMonthlyUsd)) {
      setProblem(`Enter an amount from ${minMonthlyUsd} to ${maxMonthlyUsd}, or leave it empty for no limit`)
      return
    }
    setProblem(null)
    try {
      await update.mutateAsync({ monthlyLimitUsd: value === '' ? null : amount })
      toast.success(value === '' ? 'Monthly limit removed' : 'Monthly limit saved')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid grid-cols-1 content-start gap-2">
      <span className="flex min-h-6 items-center gap-1">
        <Label htmlFor="ai-limit">Monthly limit (US$)</Label>
        <InfoTip label="About the monthly limit">
          AI stops before this app could go over it. The amounts are estimates: your provider&apos;s bill is what counts, so
          set a limit there too. Leave it empty for no limit.
        </InfoTip>
      </span>
      <div className="flex gap-2">
        <Input
          id="ai-limit"
          inputMode="decimal"
          autoComplete="off"
          placeholder="No limit"
          className="h-10 min-w-0"
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-invalid={Boolean(problem)}
          aria-describedby={problem ? 'ai-limit-error' : undefined}
        />
        {text.trim() !== savedText ? (
          <Button type="submit" className="h-10 rounded-full px-5" disabled={update.isPending}>
            {update.isPending ? 'Saving...' : 'Save'}
          </Button>
        ) : null}
      </div>
      {problem ? (
        <p id="ai-limit-error" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </form>
  )
}
