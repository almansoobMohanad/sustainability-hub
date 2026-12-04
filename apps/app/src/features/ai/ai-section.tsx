import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { toast } from '@hub/ui/components/sonner'
import { AI_PROVIDER_NAMES, percentUsed, type AiMode, type AiProviderId } from '@hub/shared/ai'
import { can, type Role } from '@hub/shared/permissions'
import { PageSection } from '@/components/page-layout'
import { errorMessage } from '@/lib/api'
import { AgreementDialog } from './agreement-dialog'
import { OwnKey } from './own-key'
import { aiSettingsQueryOptions, useUpdateAiSettings, type AiSettings } from './queries'

/*
  Company settings > AI drafting: off, our AI, or the company's own API key.
  Admins change it, Managers see it, Members don't (as with reports). It isn't
  there at all on a server without AI.
*/
export function AiSection({ companyId, role }: { companyId: string; role: Role | null }) {
  const canSee = can(role, 'reports', 'update')
  const settings = useQuery({ ...aiSettingsQueryOptions(companyId), enabled: canSee })
  // Nothing while it loads: most servers don't have AI, and the section would flash
  if (!canSee || settings.isPending) return null
  if (settings.data && !settings.data.hub && !settings.data.own) return null

  return (
    <PageSection
      id="settings-ai"
      title="AI drafting"
      info="AI can write first drafts of report texts from your company's information. A person has to check every draft. Everything else works without AI."
    >
      {settings.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(settings.error)}
        </p>
      ) : can(role, 'ai', 'manage') ? (
        <AiForm companyId={companyId} settings={settings.data} />
      ) : (
        <AiSummary settings={settings.data} />
      )}
    </PageSection>
  )
}

/** For Managers: what's in use, and how much of this month is left */
function AiSummary({ settings }: { settings: AiSettings }) {
  const { mode, hub, own } = settings
  const model = own?.models.find((option) => option.id === own.model && option.provider === own.key?.provider)
  return (
    <>
      <p className="text-sm">
        {mode === 'off'
          ? 'Off'
          : mode === 'hub'
            ? `Our AI${hub ? ` (${hub.modelLabel}, run by ${AI_PROVIDER_NAMES[hub.provider]})` : ''}`
            : `Your company's ${own?.key ? AI_PROVIDER_NAMES[own.key.provider] : ''} key${model ? ` (${model.label})` : ''}`}
      </p>
      <Usage settings={settings} mode={mode} />
    </>
  )
}

const OPTIONS: Record<AiMode, { label: string; description: string }> = {
  off: { label: 'Off', description: 'Nothing is sent to an AI provider.' },
  hub: { label: 'Our AI', description: 'Uses the monthly allowance we give your company.' },
  own: {
    label: 'Your own API key',
    description: "Uses your company's account with an AI provider, which bills you.",
  },
}

function AiForm({ companyId, settings }: { companyId: string; settings: AiSettings }) {
  const { mode: saved, hub, own } = settings
  const update = useUpdateAiSettings(companyId)
  const [choice, setChoice] = useState<AiMode | null>(null)
  const [agreeing, setAgreeing] = useState<AiProviderId | null>(null)
  const selected = choice ?? saved
  // The one in use stays visible even if this server no longer has it, so it can be turned off
  const modes = (['off', 'hub', 'own'] as const).filter(
    (mode) => mode === 'off' || mode === saved || (mode === 'hub' ? hub : own),
  )
  /** Who would get the data, if AI can be turned on like this */
  const provider = selected === 'hub' ? hub?.provider : selected === 'own' ? own?.key?.provider : undefined

  async function turnOff() {
    try {
      await update.mutateAsync({ mode: 'off' })
      setChoice(null)
      toast.success('AI is off')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <>
      {/* Native radio buttons shown as options (keyboard friendly), like Verification */}
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-3">
        <legend className="sr-only">AI drafting</legend>
        {modes.map((mode) => (
          <label
            key={mode}
            className="flex cursor-pointer flex-col gap-1 rounded-xl border p-4 transition-colors hover:bg-muted/40 has-checked:border-emerald-600 has-checked:bg-emerald-50/50 has-checked:ring-1 has-checked:ring-emerald-600 has-focus-visible:ring-3 has-focus-visible:ring-ring/50 motion-reduce:transition-none dark:has-checked:bg-emerald-950/30"
          >
            <input
              type="radio"
              name="ai-mode"
              className="sr-only"
              checked={selected === mode}
              onChange={() => setChoice(mode)}
            />
            <span className="text-sm font-medium">
              {OPTIONS[mode].label}
              {mode === saved ? <span className="font-normal text-muted-foreground"> (now)</span> : null}
            </span>
            <span className="text-xs leading-relaxed text-muted-foreground">{OPTIONS[mode].description}</span>
          </label>
        ))}
      </fieldset>

      {selected === 'hub' && hub ? (
        <p className="text-sm">
          {hub.modelLabel}, run by {AI_PROVIDER_NAMES[hub.provider]}.{' '}
          <span className="text-muted-foreground">Still being tested: use made-up data only for now.</span>
        </p>
      ) : null}
      {selected !== 'off' ? <Usage settings={settings} mode={selected} /> : null}
      {selected === 'own' && own ? <OwnKey companyId={companyId} own={own} inUse={saved === 'own'} /> : null}

      {selected === 'off' && saved !== 'off' ? (
        <Button className="h-10 w-fit rounded-full px-5" onClick={() => void turnOff()} disabled={update.isPending}>
          {update.isPending ? 'Saving...' : 'Turn AI off'}
        </Button>
      ) : null}
      {selected !== 'off' && selected !== saved && provider ? (
        <Button className="h-10 w-fit rounded-full px-5" onClick={() => setAgreeing(provider)}>
          {selected === 'hub' ? 'Use our AI' : 'Use this key'}
        </Button>
      ) : null}

      {agreeing && selected !== 'off' ? (
        <AgreementDialog
          provider={agreeing}
          ours={selected === 'hub'}
          confirmLabel="Agree and turn on"
          pendingLabel="Saving..."
          onClose={() => setAgreeing(null)}
          onConfirm={async () => {
            await update.mutateAsync({ mode: selected, agreed: true })
            setAgreeing(null)
            setChoice(null)
            toast.success(selected === 'hub' ? 'AI now uses our AI' : 'AI now uses your own API key')
          }}
        />
      ) : null}
    </>
  )
}

const dollars = (amount: number) =>
  `US$${amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** This month: a share of our allowance, or an estimate in dollars for an own key */
function Usage({ settings, mode }: { settings: AiSettings; mode: AiMode }) {
  const { hub, own } = settings
  // UTC, as the months are counted: in other time zones it could show the day before or after
  const restart = new Date(settings.resetsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })

  if (mode === 'hub') {
    if (!hub) return <Notice>Our AI isn&apos;t available right now.</Notice>
    if (hub.allowanceUsd === 0) return <Notice>Your company has no AI allowance yet. Ask us for one.</Notice>
    const percent = percentUsed(hub.usedUsd, hub.allowanceUsd)
    return (
      <>
        {hub.paused ? <Notice>Our AI is paused at the moment.</Notice> : null}
        <Bar percent={percent} text={`${percent}% of this month's allowance used. Starts again on ${restart}.`} />
      </>
    )
  }

  if (mode === 'own' && own?.key) {
    const limit = own.monthlyLimitUsd
    const used = own.usedUsd > 0 && own.usedUsd < 0.01 ? 'less than US$0.01' : `about ${dollars(own.usedUsd)}`
    if (limit === null) {
      return <p className="text-sm text-muted-foreground tabular-nums">This month: {used} used, no limit here.</p>
    }
    return (
      <Bar
        percent={percentUsed(own.usedUsd, limit)}
        text={`This month: ${used} of ${dollars(limit)} used. Starts again on ${restart}.`}
      />
    )
  }
  if (mode === 'own' && !own) return <Notice>Own API keys aren&apos;t available right now.</Notice>
  return null
}

/** The text says it all; the bar is only a picture of it */
function Bar({ percent, text }: { percent: number; text: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="h-1.5 max-w-md overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full rounded-full bg-emerald-600 dark:bg-emerald-400" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-sm text-muted-foreground tabular-nums">{text}</p>
    </div>
  )
}

/** Waiting for someone (amber, as everywhere in the app) */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-amber-800 dark:text-amber-200">
      <Clock className="size-4 shrink-0" strokeWidth={2.5} aria-hidden />
      <span>{children}</span>
    </p>
  )
}
