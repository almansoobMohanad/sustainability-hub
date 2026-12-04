import { useId } from 'react'
import { Checkbox } from '@hub/ui/components/checkbox'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Textarea } from '@hub/ui/components/textarea'
import {
  IFRS_LIMITS,
  IFRS_RELIEF_INFO,
  IFRS_REPORT_TYPES,
  IFRS_REPORT_TYPE_INFO,
  NSRF_GROUPS,
  NSRF_GROUP_INFO,
  availableReliefs,
  type IfrsRelief,
} from '@hub/shared/ifrs'
import type { SetupInput } from './queries'

/*
  A report's settings, the same in "New report" and "Report settings": the
  report type (option cards), the NSRF group, whether it's the first report,
  and the transition reliefs this report may use (each needs the reason the
  report states). Only the reliefs the rules allow are offered; a choice that
  makes one unavailable takes it out.
*/

const OPTION =
  'flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 text-sm transition-colors hover:bg-muted/40 has-checked:border-emerald-600 has-checked:bg-emerald-50/60 has-focus-visible:ring-3 has-focus-visible:ring-ring/50 motion-reduce:transition-none dark:has-checked:border-emerald-400 dark:has-checked:bg-emerald-950/30'

export function SetupFields({
  value,
  onChange,
  periodStartYear,
  reasonErrors,
}: {
  value: SetupInput
  onChange: (value: SetupInput) => void
  /** The calendar year the financial year starts in (decides which reliefs are open) */
  periodStartYear: number
  /** Reliefs whose reason is still missing (shown after a submit) */
  reasonErrors: Set<IfrsRelief>
}) {
  const id = useId()
  const allowed = availableReliefs({ ...value, periodStartYear })

  // A change that closes a relief takes it out of the report
  function update(changes: Partial<SetupInput>) {
    const next = { ...value, ...changes }
    const open = availableReliefs({ ...next, periodStartYear })
    onChange({ ...next, reliefs: next.reliefs.filter((use) => open.includes(use.relief)) })
  }
  const used = (relief: IfrsRelief) => value.reliefs.find((use) => use.relief === relief)
  function toggleRelief(relief: IfrsRelief, on: boolean) {
    // In the order of the list, so the report reads the same whatever was ticked first
    const reliefs = on ? [...value.reliefs, { relief, reason: '' }] : value.reliefs.filter((use) => use.relief !== relief)
    update({ reliefs: allowed.filter((one) => reliefs.some((use) => use.relief === one)).map((one) => reliefs.find((use) => use.relief === one)!) })
  }
  function setReason(relief: IfrsRelief, reason: string) {
    onChange({ ...value, reliefs: value.reliefs.map((use) => (use.relief === relief ? { ...use, reason } : use)) })
  }

  return (
    <>
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Report type</legend>
        {IFRS_REPORT_TYPES.map((type) => (
          <label key={type} className={OPTION}>
            <input
              type="radio"
              name={`${id}-type`}
              className="mt-0.5 size-4 shrink-0 accent-emerald-600 dark:accent-emerald-400"
              checked={value.type === type}
              onChange={() => update({ type })}
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">{IFRS_REPORT_TYPE_INFO[type].label}</span>
              <span className="text-muted-foreground">{IFRS_REPORT_TYPE_INFO[type].info}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-group`}>National Sustainability Reporting Framework group</Label>
        <Select value={value.nsrfGroup} onValueChange={(nsrfGroup) => update({ nsrfGroup: nsrfGroup as SetupInput['nsrfGroup'] })}>
          <SelectTrigger id={`${id}-group`} className="w-full data-[size=default]:h-10">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {NSRF_GROUPS.map((group) => (
              <SelectItem key={group} value={group}>
                {NSRF_GROUP_INFO[group].label}
                {NSRF_GROUP_INFO[group].from ? ` (from ${NSRF_GROUP_INFO[group].from})` : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{NSRF_GROUP_INFO[value.nsrfGroup].info}</p>
      </div>

      {value.type === 's2' ? (
        <>
          <label className="flex items-start gap-3 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={value.firstReport}
              onCheckedChange={(checked) => update({ firstReport: checked === true })}
            />
            <span>This is our first report under IFRS S1 and S2</span>
          </label>

          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">Transition reliefs</legend>
            {allowed.length === 0 ? (
              <p className="text-sm text-muted-foreground">None are available for this group and financial year.</p>
            ) : (
              allowed.map((relief) => {
                const use = used(relief)
                const reasonId = `${id}-${relief}-reason`
                const missing = reasonErrors.has(relief) && !use?.reason.trim()
                return (
                  <div key={relief} className="flex flex-col gap-2">
                    <label className="flex items-start gap-3 text-sm">
                      <Checkbox className="mt-0.5" checked={Boolean(use)} onCheckedChange={(checked) => toggleRelief(relief, checked === true)} />
                      <span className="flex flex-col gap-0.5">
                        <span className="font-medium">{IFRS_RELIEF_INFO[relief].label}</span>
                        <span className="text-muted-foreground">{IFRS_RELIEF_INFO[relief].info}</span>
                      </span>
                    </label>
                    {use ? (
                      <div className="ml-7 flex flex-col gap-1.5">
                        <Label htmlFor={reasonId} className="text-xs font-medium">
                          Why the report uses it
                        </Label>
                        <Textarea
                          id={reasonId}
                          value={use.reason}
                          maxLength={IFRS_LIMITS.reasonLength}
                          aria-invalid={missing}
                          aria-describedby={missing ? `${reasonId}-error` : undefined}
                          className="max-h-40 min-h-16 resize-none"
                          onChange={(event) => setReason(relief, event.target.value)}
                        />
                        {missing ? (
                          <p id={`${reasonId}-error`} className="text-xs text-destructive">
                            Give the reason; the report states it.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )
              })
            )}
          </fieldset>
        </>
      ) : null}
    </>
  )
}

