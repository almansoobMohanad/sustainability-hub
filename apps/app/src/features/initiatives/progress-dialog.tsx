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
import { cn } from '@hub/ui/lib/utils'
import {
  ASSIGNEE_STATUSES,
  INITIATIVE_LIMITS,
  INITIATIVE_STATUSES,
  INITIATIVE_STATUS_LABELS,
  type InitiativeStatus,
} from '@hub/shared/initiatives'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { INITIATIVE_STATUS_STYLE } from './format'
import { useDeleteInitiative, useUpdateProgress, type Initiative } from './queries'

/*
  "Update progress": status, how much is done and a note for the log. The
  people assigned may do it whatever their role, without cancelling (that's
  for Admins and Managers, who also see Cancelled here).
*/
export function ProgressDialog({
  companyId,
  initiative,
  manages,
  onClose,
}: {
  companyId: string
  initiative: Initiative
  /** Admins and Managers: every status, Cancelled included */
  manages: boolean
  onClose: () => void
}) {
  const id = useId()
  const [status, setStatus] = useState<InitiativeStatus>(initiative.status)
  const [progress, setProgress] = useState(String(initiative.progress))
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const update = useUpdateProgress(companyId)
  const statuses = manages ? INITIATIVE_STATUSES : ASSIGNEE_STATUSES

  async function submit(event: FormEvent) {
    event.preventDefault()
    const value = /^\s*\d+\s*$/.test(progress) ? Number(progress) : Number.NaN
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      setError('Progress is a whole number from 0 to 100%.')
      document.getElementById(`${id}-progress`)?.focus()
      return
    }
    if (note.trim().length > INITIATIVE_LIMITS.note) {
      setError(`Keep the note under ${INITIATIVE_LIMITS.note} characters.`)
      return
    }
    if (status === initiative.status && value === initiative.progress && !note.trim()) {
      onClose()
      return
    }
    setError(null)
    try {
      await update.mutateAsync({ id: initiative.id, revision: initiative.revision, status, progress: value, note: note.trim() || null })
      toast.success('Progress updated')
      onClose()
    } catch (failure) {
      setError(
        failure instanceof ApiRequestError && failure.code === 'initiative_changed'
          ? 'Someone changed this initiative meanwhile. Close this window to see their changes, then try again.'
          : errorMessage(failure),
      )
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !update.isPending && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>Update progress</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">{initiative.title}</DialogDescription>
          </DialogHeader>

          <fieldset className="grid min-w-0 grid-cols-1 gap-2">
            <legend className="mb-2 text-sm font-medium">Status</legend>
            <div className="grid min-w-0 grid-cols-2 gap-2">
              {statuses.map((option) => {
                const style = INITIATIVE_STATUS_STYLE[option]
                const Icon = style.icon
                return (
                  <label
                    key={option}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-checked:border-foreground/40 has-checked:bg-muted/60 has-focus-visible:ring-3 has-focus-visible:ring-ring/50',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${id}-status`}
                      className="sr-only"
                      checked={status === option}
                      onChange={() => {
                        setStatus(option)
                        if (option === 'done') setProgress('100')
                      }}
                    />
                    <Icon className={cn('size-4', style.iconClass)} aria-hidden />
                    {INITIATIVE_STATUS_LABELS[option]}
                  </label>
                )
              })}
            </div>
          </fieldset>

          <div className="grid min-w-0 grid-cols-1 gap-2">
            <Label htmlFor={`${id}-progress`}>Progress</Label>
            <div className="flex w-32 items-center rounded-md border shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
              <input
                id={`${id}-progress`}
                inputMode="numeric"
                className="h-10 min-w-0 flex-1 rounded-md bg-transparent px-3 text-sm outline-none"
                value={progress}
                onChange={(event) => setProgress(event.target.value)}
              />
              <span className="pr-3 text-sm text-muted-foreground">%</span>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-2">
            <Label htmlFor={`${id}-note`}>Note (optional)</Label>
            <Textarea
              id={`${id}-note`}
              className="min-h-16 resize-none [field-sizing:content] max-h-48"
              placeholder="What happened, what's next"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={update.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={update.isPending}>
              {update.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Delete a cancelled initiative for good (Admins); its history entry stays */
export function DeleteInitiativeDialog({
  companyId,
  initiative,
  onClose,
  onDeleted,
}: {
  companyId: string
  initiative: Initiative
  onClose: () => void
  onDeleted: () => void
}) {
  const remove = useDeleteInitiative(companyId)
  const [error, setError] = useState<string | null>(null)
  return (
    <AlertDialog open onOpenChange={(open) => !open && !remove.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this initiative for good?</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            “{initiative.title}” is deleted with its progress log. Targets stop listing it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full" disabled={remove.isPending}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            className="rounded-full"
            disabled={remove.isPending}
            onClick={async (event) => {
              event.preventDefault()
              try {
                await remove.mutateAsync(initiative.id)
                toast.success(`Deleted "${initiative.title}"`)
                onDeleted()
              } catch (failure) {
                setError(errorMessage(failure))
              }
            }}
          >
            {remove.isPending ? 'Deleting...' : 'Delete for good'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
