import { useId, useState, type FormEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { IFRS_SECTIONS, financialYear, financialYearLabel, startedFinancialYears, type IfrsRelief } from '@hub/shared/ifrs'
import { errorMessage } from '@/lib/api'
import { MONTHS } from './labels'
import { useChangeSettings, useCreateReport, type IfrsReport, type SetupInput } from './queries'
import { SetupFields } from './setup-fields'
import { DEFAULT_SETUP, cleanSetup, reliefsWithoutReason } from './setup'

/*
  Starting a report and changing its settings. Both use SetupFields; starting
  one also asks for the financial year (and, the first time, the month the
  company's financial year ends in, which is then saved for the company).
*/

/** Today on this computer as YYYY-MM-DD (the API allows a little more, never less) */
const localToday = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function NewReportDialog({
  companyId,
  financialYearEndMonth,
  existingYears,
  onClose,
}: {
  companyId: string
  /** The company's year end; null = asked here */
  financialYearEndMonth: number | null
  existingYears: number[]
  onClose: () => void
}) {
  const id = useId()
  const navigate = useNavigate()
  const create = useCreateReport(companyId)
  const [month, setMonth] = useState(financialYearEndMonth ?? 12)
  const years = startedFinancialYears(month, localToday()).filter((year) => !existingYears.includes(year))
  const [chosenYear, setChosenYear] = useState<number | null>(null)
  const year = chosenYear !== null && years.includes(chosenYear) ? chosenYear : (years[0] ?? null)
  const [setup, setSetup] = useState<SetupInput>(DEFAULT_SETUP)
  const [reasonErrors, setReasonErrors] = useState<Set<IfrsRelief>>(new Set())
  const [failure, setFailure] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (year === null) return
    const missing = reliefsWithoutReason(setup)
    setReasonErrors(missing)
    setFailure(null)
    if (missing.size > 0) return
    try {
      await create.mutateAsync({
        ...cleanSetup(setup),
        year,
        ...(financialYearEndMonth === null ? { financialYearEndMonth: month } : {}),
      })
      toast.success(`Started the ${financialYearLabel(year, month)} report`)
      onClose()
      void navigate({ to: '/reports/ifrs/$year', params: { year: String(year) } })
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>New report</DialogTitle>
            <DialogDescription>
              One report per financial year. It starts empty; the settings can be changed later.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {financialYearEndMonth === null ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${id}-month`}>Your financial year ends in</Label>
                <Select value={String(month)} onValueChange={(value) => setMonth(Number(value))}>
                  <SelectTrigger id={`${id}-month`} className="w-full data-[size=default]:h-10">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {MONTHS.map((name, index) => (
                      <SelectItem key={name} value={String(index + 1)}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Saved for your company. Admins can change it in Company settings.</p>
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-year`}>Financial year</Label>
              {years.length === 0 ? (
                <p className="text-sm text-muted-foreground">Every financial year that can have a report already has one.</p>
              ) : (
                <Select value={String(year)} onValueChange={(value) => setChosenYear(Number(value))}>
                  <SelectTrigger id={`${id}-year`} className="w-full data-[size=default]:h-10">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {years.map((option) => (
                      <SelectItem key={option} value={String(option)}>
                        {financialYearLabel(option, month)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          {year !== null ? (
            <SetupFields
              value={setup}
              onChange={setSetup}
              periodStartYear={Number(financialYear(year, month).start.slice(0, 4))}
              reasonErrors={reasonErrors}
            />
          ) : null}

          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={create.isPending || year === null}>
              {create.isPending ? 'Starting...' : 'Start report'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const SECTION_TITLES = new Map(IFRS_SECTIONS.map((section) => [section.id, section.title]))

export function SettingsDialog({
  companyId,
  report,
  beforeSave,
  onClose,
}: {
  companyId: string
  report: IfrsReport
  /** Sends answers still waiting in the autosave first */
  beforeSave: () => Promise<void>
  onClose: () => void
}) {
  const change = useChangeSettings(companyId, report.year)
  const [setup, setSetup] = useState<SetupInput>({
    type: report.type,
    nsrfGroup: report.nsrfGroup,
    firstReport: report.firstReport,
    reliefs: report.reliefs,
  })
  const [reasonErrors, setReasonErrors] = useState<Set<IfrsRelief>>(new Set())
  const [failure, setFailure] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const missing = reliefsWithoutReason(setup)
    setReasonErrors(missing)
    setFailure(null)
    if (missing.size > 0) return
    try {
      await beforeSave()
      const { checkAgain } = await change.mutateAsync(cleanSetup(setup))
      toast.success('Report settings saved', {
        description:
          checkAgain.length > 0
            ? `The questions changed in ${checkAgain.map((sectionId) => SECTION_TITLES.get(sectionId)).join(', ')}: check ${checkAgain.length === 1 ? 'it' : 'them'} again.`
            : undefined,
      })
      onClose()
    } catch (error) {
      setFailure(errorMessage(error))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>Report settings</DialogTitle>
            <DialogDescription>
              Answers are kept when the questions change. Approved sections whose questions change have to be checked again.
            </DialogDescription>
          </DialogHeader>
          <SetupFields
            value={setup}
            onChange={setSetup}
            periodStartYear={Number(report.periodStart.slice(0, 4))}
            reasonErrors={reasonErrors}
          />
          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={change.isPending}>
              {change.isPending ? 'Saving...' : 'Save settings'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
