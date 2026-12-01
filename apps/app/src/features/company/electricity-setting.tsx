import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowRight, Clock } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Checkbox } from '@hub/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import {
  ELECTRICITY_REGIONS,
  ELECTRICITY_REGION_LABELS,
  isGridRegion,
  type ElectricityRegion,
  type GridRegion,
} from '@hub/shared/factors'
import {
  electricityPreviewQueryOptions,
  useChangeElectricity,
  type ElectricityPreview,
} from '@/features/factors/own-factors'
import { companySettingsQueryOptions } from '@/features/factors/queries'
import { errorMessage } from '@/lib/api'
import { formatNumber, formatTonnes } from '@/lib/format'

/*
  The company's electricity grid. Choosing one always opens a review first: it
  shows which existing entries use another grid's factor, with their totals
  before and after, and the Admin ticks the grids to move (or none). The same
  review can be opened later for the saved grid, to move what's left or fix a
  wrong choice. Nothing is saved until it's confirmed, and the server refuses
  if anything shown has changed since.
*/

export function ElectricitySetting({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const settings = useQuery(companySettingsQueryOptions(companyId))
  const [choice, setChoice] = useState<ElectricityRegion | null>(null)
  const [reviewing, setReviewing] = useState<ElectricityRegion | null>(null)
  const saved = settings.data?.electricityRegion ?? null
  const selected = choice ?? saved

  if (settings.isPending) return <Skeleton className="h-10 w-full max-w-sm" />
  if (!canEdit) return <p className="text-sm">{saved ? ELECTRICITY_REGION_LABELS[saved] : 'Not chosen yet'}</p>
  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Select value={selected ?? ''} onValueChange={(value) => setChoice(value as ElectricityRegion)}>
          <SelectTrigger aria-label="Electricity grid" className="w-full data-[size=default]:h-10 sm:max-w-sm">
            <SelectValue placeholder="Choose your electricity grid" />
          </SelectTrigger>
          <SelectContent>
            {ELECTRICITY_REGIONS.map((region) => (
              <SelectItem key={region} value={region}>
                {ELECTRICITY_REGION_LABELS[region]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selected && selected !== saved ? (
          <Button className="h-10 w-fit rounded-full px-5" onClick={() => setReviewing(selected)}>
            Review change
          </Button>
        ) : isGridRegion(saved) ? (
          <Button variant="outline" className="h-10 w-fit rounded-full px-5" onClick={() => setReviewing(saved)}>
            Check existing entries
          </Button>
        ) : null}
      </div>
      {reviewing ? (
        <ElectricityDialog
          companyId={companyId}
          region={reviewing}
          onClose={() => setReviewing(null)}
          onSaved={() => {
            setChoice(null)
            setReviewing(null)
          }}
        />
      ) : null}
    </>
  )
}

type DialogProps = { companyId: string; region: ElectricityRegion; onClose: () => void; onSaved: () => void }

function ElectricityDialog({ companyId, region, onClose, onSaved }: DialogProps) {
  const preview = useQuery(electricityPreviewQueryOptions(companyId, region))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[88svh] flex-col gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Electricity: {ELECTRICITY_REGION_LABELS[region]}</DialogTitle>
          <DialogDescription>Check what changes. Nothing is saved until you confirm.</DialogDescription>
        </DialogHeader>
        {preview.isPending ? (
          <div className="space-y-3" aria-label="Working out what changes">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : preview.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(preview.error)}
          </p>
        ) : (
          <Review
            companyId={companyId}
            preview={preview.data}
            loading={preview.isFetching}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

const entriesText = (count: number) => `${formatNumber(count)} ${count === 1 ? 'entry' : 'entries'}`

/** "8.0 t to 33.3 t" needs enough digits to show small changes */
const tonnes = (kg: number) => `${formatTonnes(kg, kg < 100_000 ? 3 : 1)} t`

function Review({
  companyId,
  preview,
  loading,
  onClose,
  onSaved,
}: {
  companyId: string
  preview: ElectricityPreview
  loading: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const navigate = useNavigate()
  const change = useChangeElectricity(companyId)
  const [failure, setFailure] = useState<string | null>(null)
  // UK electricity is ticked: companies recorded it there only because nothing else existed.
  // Another Malaysian grid may be right for those entries, so the Admin has to tick it.
  const [ticked, setTicked] = useState<Set<GridRegion>>(new Set(['uk']))

  const { region, grids } = preview
  const label = ELECTRICITY_REGION_LABELS[region]
  const chosen = grids.filter((grid) => ticked.has(grid.region))
  const sum = (key: 'entries' | 'verified' | 'currentKg' | 'newKg') => chosen.reduce((total, grid) => total + grid[key], 0)
  const [entries, verified, currentKg, newKg] = [sum('entries'), sum('verified'), sum('currentKg'), sum('newKg')]
  const isSaved = preview.currentRegion === region
  const nothingToDo = isSaved && grids.length === 0 && !preview.startsTracking && !preview.stopsTrackingUk

  async function apply() {
    setFailure(null)
    try {
      const result = await change.mutateAsync({ region, move: chosen.map((grid) => grid.region), token: preview.token })
      toast.success(
        result.moved > 0 ? `Moved ${entriesText(result.moved)} to ${label}` : `Electricity set to ${label}`,
        result.reopened > 0
          ? {
              description: `${entriesText(result.reopened)} ${result.reopened === 1 ? 'needs' : 'need'} to be verified again.`,
              action: {
                label: 'Review now',
                onClick: () => void navigate({ to: '/emissions', search: { year: 'all', status: 'pending' } }),
              },
            }
          : undefined,
      )
      onSaved()
    } catch (error) {
      // After "something changed", the preview reloads by itself and shows the new numbers
      setFailure(errorMessage(error))
    }
  }

  return (
    <>
      <div className="-mx-4 min-h-0 flex-1 space-y-5 overflow-y-auto px-4 text-sm">
        {grids.length > 0 ? (
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-2 font-semibold">Move existing entries to {label}</legend>
            <div className="divide-y rounded-xl border">
              {grids.map((grid) => (
                <label key={grid.region} className="flex cursor-pointer items-start gap-3 px-4 py-3">
                  <Checkbox
                    className="mt-0.5"
                    checked={ticked.has(grid.region)}
                    onCheckedChange={(checked) =>
                      setTicked((previous) => {
                        const next = new Set(previous)
                        if (checked === true) next.add(grid.region)
                        else next.delete(grid.region)
                        return next
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{ELECTRICITY_REGION_LABELS[grid.region]}</span>
                    <span className="block text-muted-foreground tabular-nums">
                      {entriesText(grid.entries)}
                      {grid.verified > 0 ? ` (${formatNumber(grid.verified)} verified)` : null},{' '}
                      {formatNumber(grid.kwh, 0)} kWh
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 tabular-nums">
                      <span className="sr-only">Emissions now </span>
                      {tonnes(grid.currentKg)}
                      <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                      <span className="sr-only"> would become </span>
                      <span className="font-medium">{tonnes(grid.newKg)} CO2e</span>
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Each entry gets the factor of its own year, and its history records the change. All entries of a grid move
              together. Entries with your own factors aren&apos;t listed and don&apos;t change.
            </p>
          </fieldset>
        ) : region === 'other' ? (
          <p>
            There is no built-in electricity factor for other countries. Add your grid&apos;s factor as a new source on{' '}
            <Link to="/settings/sources" className="font-medium underline underline-offset-4">
              Emission sources
            </Link>
            . Your existing entries and sources don&apos;t change.
          </p>
        ) : (
          <p>No existing entries use another grid&apos;s factors.</p>
        )}

        {/* With one grid, its row already says it */}
        {chosen.length > 1 ? (
          <div aria-live="polite" className="rounded-xl bg-muted/50 px-4 py-3">
            <p className="text-muted-foreground">{entriesText(entries)} in total</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-lg font-semibold tabular-nums">
              <span className="sr-only">From </span>
              {tonnes(currentKg)}
              <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
              <span className="sr-only"> to </span>
              {tonnes(newKg)} CO2e
            </p>
          </div>
        ) : null}

        {verified > 0 && preview.requireVerification ? (
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-amber-950 ring-1 ring-amber-300/70 ring-inset dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-800">
            <Clock className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" strokeWidth={2.5} aria-hidden />
            <span>
              {verified === 1
                ? '1 verified entry goes back to Pending, because its numbers change. It needs'
                : `${formatNumber(verified)} verified entries go back to Pending, because their numbers change. They need`}{' '}
              to be verified again before reports count {verified === 1 ? 'it' : 'them'}.
            </span>
          </p>
        ) : verified > 0 ? (
          <p>
            {verified === 1 ? '1 verified entry stays' : `${formatNumber(verified)} verified entries stay`} verified: your
            company verifies entries automatically.
          </p>
        ) : null}

        {preview.startsTracking || preview.stopsTrackingUk ? (
          <div>
            <p className="font-semibold">Emission sources</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
              {preview.startsTracking ? <li>{label} electricity is added, for new entries.</li> : null}
              {preview.stopsTrackingUk ? (
                <li>UK electricity is removed. You can add it again on the Emission sources page.</li>
              ) : null}
            </ul>
          </div>
        ) : null}
      </div>

      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}
      <DialogFooter>
        <Button variant="outline" className="rounded-full" onClick={onClose}>
          {nothingToDo ? 'Close' : 'Cancel'}
        </Button>
        {nothingToDo ? null : (
          <Button
            className="rounded-full"
            disabled={change.isPending || loading || (isSaved && entries === 0 && !preview.startsTracking && !preview.stopsTrackingUk)}
            onClick={() => void apply()}
          >
            {change.isPending
              ? 'Saving...'
              : entries === 0
                ? `Use ${label}`
                : isSaved
                  ? `Move ${entriesText(entries)}`
                  : `Use ${label} and move ${entriesText(entries)}`}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}
