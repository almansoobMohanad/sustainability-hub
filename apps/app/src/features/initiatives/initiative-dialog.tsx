import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@hub/ui/components/button'
import { Checkbox } from '@hub/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { cn } from '@hub/ui/lib/utils'
import {
  INITIATIVE_LIMITS,
  INITIATIVE_STATUSES,
  INITIATIVE_STATUS_LABELS,
  initiativeProblem,
  type InitiativeInput,
  type InitiativeStatus,
} from '@hub/shared/initiatives'
import { TARGET_SCOPES, type TargetScope } from '@hub/shared/targets'
import { InfoTip } from '@/components/info-tip'
import { companySourcesQueryOptions } from '@/features/factors/queries'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { kgFromTonnes, tonnesField } from './format'
import { initiativePeopleQueryOptions, useSaveInitiative, type Initiative } from './queries'

/*
  Adding or changing an initiative (Admins and Managers). The expected saving
  is typed in tonnes a year; the sources it works on are the company's own
  list of the same scope; anyone in the company can be assigned (they may
  then update its progress). Mounted only while open, so it starts fresh.
*/

type Draft = {
  title: string
  description: string
  scope: TargetScope
  tonnes: string
  startYear: string
  status: InitiativeStatus
  progress: string
  sourceIds: string[]
  assigneeIds: string[]
}

type Errors = Partial<Record<keyof InitiativeInput, string>>

function startDraft(initiative: Initiative | null, thisYear: number, scope: TargetScope | null): Draft {
  if (initiative) {
    return {
      title: initiative.title,
      description: initiative.description ?? '',
      scope: initiative.scope,
      tonnes: tonnesField(initiative.kgPerYear),
      startYear: String(initiative.startYear),
      status: initiative.status,
      progress: String(initiative.progress),
      sourceIds: initiative.sources.map((source) => source.id),
      assigneeIds: initiative.assignees.map((person) => person.id),
    }
  }
  return {
    title: '',
    description: '',
    scope: scope ?? 1,
    tonnes: '',
    startYear: String(thisYear + 1),
    status: 'planned',
    progress: '0',
    sourceIds: [],
    assigneeIds: [],
  }
}

const whole = (text: string) => (/^\s*\d+\s*$/.test(text) ? Number(text) : Number.NaN)

function inputOf(draft: Draft): InitiativeInput {
  return {
    title: draft.title.trim(),
    description: draft.description.trim() || null,
    scope: draft.scope,
    kgPerYear: kgFromTonnes(draft.tonnes),
    startYear: whole(draft.startYear),
    status: draft.status,
    progress: whole(draft.progress),
    sourceIds: draft.sourceIds,
    assigneeIds: draft.assigneeIds,
  }
}

function Field({
  id,
  label,
  error,
  info,
  children,
  className,
}: {
  id: string
  label: string
  error?: string
  info?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('grid min-w-0 grid-cols-1 content-start gap-2', className)}>
      <div className="flex h-5 items-center gap-1">
        <Label htmlFor={id}>{label}</Label>
        {info ? <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip> : null}
      </div>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const invalid = (id: string, error?: string) => (error ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {})

export function InitiativeDialog({
  companyId,
  meId,
  initiative,
  initialScope = null,
  thisYear,
  onClose,
  onSaved,
}: {
  companyId: string
  meId: string
  initiative: Initiative | null
  initialScope?: TargetScope | null
  thisYear: number
  onClose: () => void
  onSaved?: (saved: Initiative) => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(() => startDraft(initiative, thisYear, initialScope))
  const [errors, setErrors] = useState<Errors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [sourceFilter, setSourceFilter] = useState('')
  const save = useSaveInitiative(companyId)
  const sources = useQuery(companySourcesQueryOptions(companyId, thisYear))
  const people = useQuery(initiativePeopleQueryOptions(companyId))

  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }))

  // The company's sources of this scope, plus any linked before that the company no longer tracks (they may stay)
  const tracked = (sources.data?.sources ?? [])
    .filter((source) => source.scope === draft.scope)
    .map((source) => ({ id: source.id, category: source.category, name: source.name }))
  const kept = (initiative?.sources ?? []).filter(
    (source) => initiative?.scope === draft.scope && !tracked.some((item) => item.id === source.id),
  )
  const options = [...tracked, ...kept].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
  const words = sourceFilter.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shownSources = options.filter((source) => {
    const text = `${source.category} ${source.name}`.toLowerCase()
    return words.every((word) => text.includes(word)) || draft.sourceIds.includes(source.id)
  })

  function chooseScope(scope: TargetScope) {
    // Sources belong to one scope: the others drop out
    setDraft((current) => ({ ...current, scope, sourceIds: scope === current.scope ? current.sourceIds : [] }))
  }

  function toggle(key: 'sourceIds' | 'assigneeIds', value: string, checked: boolean) {
    setDraft((current) => ({
      ...current,
      [key]: checked ? [...current[key], value] : current[key].filter((item) => item !== value),
    }))
  }

  function chooseStatus(status: InitiativeStatus) {
    // Done usually means all of it; people can still change the figure
    setDraft((current) => ({ ...current, status, progress: status === 'done' ? '100' : current.progress }))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFailure(null)
    const input = inputOf(draft)
    const problem = initiativeProblem(input)
    if (problem) {
      setErrors({ [problem.field]: problem.message })
      document.getElementById(`${id}-${problem.field}`)?.focus()
      return
    }
    setErrors({})
    try {
      const saved = await save.mutateAsync(initiative ? { ...input, id: initiative.id, revision: initiative.revision } : input)
      toast.success(initiative ? 'Saved the changes' : `Added "${saved.title}"`)
      onSaved?.(saved)
      onClose()
    } catch (error) {
      setFailure(
        error instanceof ApiRequestError && error.code === 'initiative_changed'
          ? 'Someone changed this initiative meanwhile. Close this window to see their changes, then try again.'
          : errorMessage(error),
      )
    }
  }

  const saving = save.isPending
  const listBox = 'grid max-h-44 min-w-0 grid-cols-1 overflow-y-auto rounded-lg border p-1'
  const option = 'flex min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60'

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-6">
          <DialogHeader>
            <DialogTitle>{initiative ? 'Edit initiative' : 'New initiative'}</DialogTitle>
            <DialogDescription>Something the company will do to cut emissions, and what it should save.</DialogDescription>
          </DialogHeader>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id={`${id}-title`} label="Name" error={errors.title} className="sm:col-span-2">
              <Input
                id={`${id}-title`}
                className="h-10"
                maxLength={INITIATIVE_LIMITS.title + 20}
                placeholder="For example: Solar panels on the warehouse roof"
                value={draft.title}
                onChange={(event) => set('title')(event.target.value)}
                {...invalid(`${id}-title`, errors.title)}
              />
            </Field>
            <Field id={`${id}-description`} label="Description (optional)" error={errors.description} className="sm:col-span-2">
              <Textarea
                id={`${id}-description`}
                className="min-h-16 resize-none [field-sizing:content] max-h-60"
                value={draft.description}
                onChange={(event) => set('description')(event.target.value)}
                {...invalid(`${id}-description`, errors.description)}
              />
            </Field>

            <Field
              id={`${id}-scope`}
              label="Scope"
              error={errors.scope}
              info="The scope whose emissions it cuts. It counts toward every current target that covers this scope."
              className="sm:col-span-2"
            >
              <div id={`${id}-scope`} className="flex w-fit rounded-full border p-0.5" role="group" aria-label="Scope" tabIndex={-1}>
                {TARGET_SCOPES.map((scope) => (
                  <Button
                    key={scope}
                    type="button"
                    size="sm"
                    variant={draft.scope === scope ? 'secondary' : 'ghost'}
                    className="h-8 rounded-full px-3"
                    aria-pressed={draft.scope === scope}
                    onClick={() => chooseScope(scope)}
                  >
                    Scope {scope}
                  </Button>
                ))}
              </div>
            </Field>

            <Field
              id={`${id}-kgPerYear`}
              label="Expected saving"
              error={errors.kgPerYear}
              info="Tonnes CO2e it should save each year once it runs, compared with not doing it. An estimate: the verified figures of your targets show what really happens."
            >
              <div className="flex min-w-0 items-center rounded-md border shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
                <input
                  id={`${id}-kgPerYear`}
                  inputMode="decimal"
                  className="h-10 min-w-0 flex-1 rounded-md bg-transparent px-3 text-sm outline-none"
                  value={draft.tonnes}
                  onChange={(event) => set('tonnes')(event.target.value)}
                  {...invalid(`${id}-kgPerYear`, errors.kgPerYear)}
                />
                <span className="shrink-0 pr-3 text-sm text-muted-foreground">t CO2e a year</span>
              </div>
            </Field>
            <Field
              id={`${id}-startYear`}
              label="Saves from"
              error={errors.startYear}
              info="The first calendar year it saves the full amount. Targets count it from this year on."
            >
              <Input
                id={`${id}-startYear`}
                inputMode="numeric"
                className="h-10"
                value={draft.startYear}
                onChange={(event) => set('startYear')(event.target.value)}
                {...invalid(`${id}-startYear`, errors.startYear)}
              />
            </Field>

            <Field id={`${id}-status`} label="Status" error={errors.status}>
              <Select value={draft.status} onValueChange={(value) => chooseStatus(value as InitiativeStatus)}>
                <SelectTrigger id={`${id}-status`} className="h-10 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INITIATIVE_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {INITIATIVE_STATUS_LABELS[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id={`${id}-progress`} label="Progress" error={errors.progress} info="How much of the work is done, 0 to 100%.">
              <div className="flex min-w-0 items-center rounded-md border shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 has-aria-invalid:border-destructive">
                <input
                  id={`${id}-progress`}
                  inputMode="numeric"
                  className="h-10 min-w-0 flex-1 rounded-md bg-transparent px-3 text-sm outline-none"
                  value={draft.progress}
                  onChange={(event) => set('progress')(event.target.value)}
                  {...invalid(`${id}-progress`, errors.progress)}
                />
                <span className="shrink-0 pr-3 text-sm text-muted-foreground">%</span>
              </div>
            </Field>

            <Field
              id={`${id}-sourceIds`}
              label={`Sources (optional${draft.sourceIds.length ? `, ${draft.sourceIds.length} chosen` : ''})`}
              error={errors.sourceIds}
              info="Your emission sources it works on, so people can see what it's about. The plan doesn't use them."
            >
              {options.length > 8 ? (
                <Input
                  aria-label="Find a source"
                  placeholder="Find a source"
                  className="h-9"
                  value={sourceFilter}
                  onChange={(event) => setSourceFilter(event.target.value)}
                />
              ) : null}
              <div id={`${id}-sourceIds`} className={listBox} role="group" aria-label="Sources" tabIndex={-1}>
                {sources.isPending ? (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading sources...</p>
                ) : shownSources.length === 0 ? (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">
                    {options.length ? 'No source matches.' : `Your company tracks no Scope ${draft.scope} sources.`}
                  </p>
                ) : (
                  shownSources.map((source) => (
                    <label key={source.id} className={option}>
                      <Checkbox
                        checked={draft.sourceIds.includes(source.id)}
                        onCheckedChange={(checked) => toggle('sourceIds', source.id, checked === true)}
                      />
                      <span className="min-w-0">
                        <span className="block truncate">{source.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{source.category}</span>
                      </span>
                    </label>
                  ))
                )}
              </div>
            </Field>
            <Field
              id={`${id}-assigneeIds`}
              label={`Assigned to (optional${draft.assigneeIds.length ? `, ${draft.assigneeIds.length}` : ''})`}
              error={errors.assigneeIds}
              info="Anyone in the company. The people assigned can update its status and progress, whatever their role."
            >
              <div id={`${id}-assigneeIds`} className={listBox} role="group" aria-label="Assigned to" tabIndex={-1}>
                {people.isPending ? (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading people...</p>
                ) : (
                  (people.data?.people ?? []).map((person) => (
                    <label key={person.id} className={option}>
                      <Checkbox
                        checked={draft.assigneeIds.includes(person.id)}
                        onCheckedChange={(checked) => toggle('assigneeIds', person.id, checked === true)}
                      />
                      <span className="truncate">
                        {person.name}
                        {person.id === meId ? ' (you)' : ''}
                      </span>
                    </label>
                  ))
                )}
              </div>
            </Field>
          </div>

          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={saving}>
              {saving ? 'Saving...' : initiative ? 'Save changes' : 'Add initiative'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
