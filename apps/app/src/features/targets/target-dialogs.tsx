import { useId, useState, type FormEvent } from 'react'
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Label } from '@hub/ui/components/label'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { TARGET_LIMITS } from '@hub/shared/targets'
import { errorMessage } from '@/lib/api'
import { reductionText, tonnesText } from './format'
import { useDeleteTarget, useRebaseTarget, type Target } from './queries'

/*
  Updating a target's base year figures (with a reason) and deleting an
  archived target for good. Mounted only while open.
*/

export function RebaseDialog({ companyId, target, onClose }: { companyId: string; target: Target; onClose: () => void }) {
  const id = useId()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const rebase = useRebaseTarget(companyId)
  const { base } = target.progress
  const change = base.kg > 0 ? ((base.currentKg - base.kg) / base.kg) * 100 : 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!reason.trim()) {
      setError('Say why the base year changes. It goes into the history.')
      document.getElementById(`${id}-reason`)?.focus()
      return
    }
    setError(null)
    try {
      await rebase.mutateAsync({ id: target.id, revision: target.revision, reason: reason.trim() })
      toast.success(`Updated the ${target.baseYear} figures of "${target.name}"`)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !rebase.isPending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>Update the {target.baseYear} figures?</DialogTitle>
            <DialogDescription>
              Entries of {target.baseYear} were added, corrected or verified after the target was set. Its base and its path move with
              them; earlier figures stay in the history.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-2 gap-3 rounded-xl border p-3 text-sm">
            <div>
              <dt className="text-muted-foreground">Kept with the target</dt>
              <dd className="font-semibold tabular-nums">{tonnesText(base.kg)} t CO2e</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Verified entries now</dt>
              <dd className="font-semibold tabular-nums">
                {tonnesText(base.currentKg)} t CO2e
                {Math.abs(change) >= 0.05 ? <span className="ml-1 font-normal text-muted-foreground">({change > 0 ? '+' : ''}{change.toFixed(1)}%)</span> : null}
              </dd>
            </div>
            {target.kind === 'intensity' && target.metric ? (
              <>
                <div>
                  <dt className="text-muted-foreground">{target.metric.name} kept</dt>
                  <dd className="tabular-nums">{base.metricValue?.toLocaleString('en') ?? 'None'}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{target.metric.name} now</dt>
                  <dd className="tabular-nums">{base.currentMetricValue?.toLocaleString('en') ?? 'Not entered'}</dd>
                </div>
              </>
            ) : null}
          </dl>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-reason`}>Reason</Label>
            <Textarea
              id={`${id}-reason`}
              className="min-h-20 resize-none [field-sizing:content]"
              placeholder="For example: the December diesel invoices were entered late"
              maxLength={TARGET_LIMITS.reason}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
            />
            {error ? (
              <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={rebase.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={rebase.isPending}>
              {rebase.isPending ? 'Updating...' : 'Update base year'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteTargetDialog({
  companyId,
  target,
  onClose,
  onDeleted,
}: {
  companyId: string
  target: Target
  onClose: () => void
  onDeleted?: () => void
}) {
  const remove = useDeleteTarget(companyId)
  async function confirm() {
    try {
      await remove.mutateAsync(target.id)
      toast.success(`Deleted "${target.name}"`)
      onDeleted?.()
      onClose()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  const latest = target.progress.latest
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this target for good?</AlertDialogTitle>
          <AlertDialogDescription>
            &ldquo;{target.name}&rdquo;
            {latest ? ` (${reductionText(latest.reductionPercent).toLowerCase()} by ${latest.year})` : ''} will be deleted. This can&apos;t be
            undone; the history keeps a note of it. Reports may need to explain why a target was dropped.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full">Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="rounded-full"
            disabled={remove.isPending}
            onClick={(event) => {
              event.preventDefault()
              void confirm()
            }}
          >
            {remove.isPending ? 'Deleting...' : 'Delete for good'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
