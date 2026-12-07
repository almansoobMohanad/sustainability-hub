import { useId, useState, type FormEvent, type ReactNode } from 'react'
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
import { Input } from '@hub/ui/components/input'
import { Label } from '@hub/ui/components/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { toast } from '@hub/ui/components/sonner'
import { Textarea } from '@hub/ui/components/textarea'
import { cn } from '@hub/ui/lib/utils'
import {
  CERTIFICATION_LIMITS,
  COSIRI_VERSIONS,
  FILE_KIND_LABELS,
  FILE_LIMITS,
  cosiriProblem,
  type CosiriInput,
  type CosiriVersion,
} from '@hub/shared/certifications'
import { InfoTip } from '@/components/info-tip'
import { ApiRequestError, errorMessage } from '@/lib/api'
import { FilePicker } from './file-picker'
import { pickFiles, type PickedFile } from './picked-files'
import { LEVEL_OPTIONS, assessmentName, localToday } from './format'
import {
  uploadFile,
  useCreateCertification,
  useDeleteCertification,
  useDeleteFile,
  useRefreshCertifications,
  useUpdateCertification,
  type Certification,
  type CertificationFile,
} from './queries'

/*
  Adding and changing a COSIRI assessment, adding documents to one, and the
  confirmations for deleting. Each dialog is mounted only while open, so it
  starts fresh.
*/

type Draft = Record<Exclude<keyof CosiriInput, 'version'>, string> & { version: CosiriVersion }
type Errors = Partial<Record<keyof CosiriInput, string>>

const EMPTY: Draft = {
  version: 'cosiri_24',
  level: '',
  score: '',
  reference: '',
  site: '',
  assessorName: '',
  assessorId: '',
  assessorOrganisation: '',
  assessedOn: '',
  issuedOn: '',
  validUntil: '',
  notes: '',
}

function draftOf(certification: Certification): Draft {
  const text = (value: string | number | null) => (value === null ? '' : String(value))
  return {
    version: certification.version,
    level: text(certification.level),
    score: text(certification.score),
    reference: text(certification.reference),
    site: text(certification.site),
    assessorName: text(certification.assessorName),
    assessorId: text(certification.assessorId),
    assessorOrganisation: text(certification.assessorOrganisation),
    assessedOn: certification.assessedOn,
    issuedOn: text(certification.issuedOn),
    validUntil: text(certification.validUntil),
    notes: text(certification.notes),
  }
}

/** The draft as the API takes it, or the first problem (the same rules the API applies) */
function check(draft: Draft): { input: CosiriInput } | { errors: Errors } {
  const text = (value: string) => value.trim() || null
  const score = draft.score.trim() === '' ? null : Number(draft.score.trim())
  if (score !== null && Number.isNaN(score)) return { errors: { score: 'Enter a number, e.g. 3.25' } }
  if (!draft.assessedOn) return { errors: { assessedOn: 'Enter the date of the assessment' } }
  const input: CosiriInput = {
    version: draft.version,
    level: draft.level === '' ? null : Number(draft.level),
    score,
    reference: text(draft.reference),
    site: text(draft.site),
    assessorName: text(draft.assessorName),
    assessorId: text(draft.assessorId),
    assessorOrganisation: text(draft.assessorOrganisation),
    assessedOn: draft.assessedOn,
    issuedOn: draft.issuedOn || null,
    validUntil: draft.validUntil || null,
    notes: text(draft.notes),
  }
  const problem = cosiriProblem(input, localToday())
  return problem ? { errors: { [problem.field]: problem.message } } : { input }
}

function Field({ id, label, error, info, children, className }: { id: string; label: string; error?: string; info?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid min-w-0 grid-cols-1 content-start gap-2', className)}>
      {/* Same height with or without an (i), so fields side by side line up */}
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

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
      <legend className="mb-3 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  )
}

/** Uploads the chosen files one after another, showing progress; the failed ones stay in the list */
async function uploadPicked(certificationId: string, picked: PickedFile[], update: (key: number, change: Partial<PickedFile>) => void) {
  let uploaded = 0
  const failed: PickedFile[] = []
  for (const item of picked) {
    if (item.problem) continue
    update(item.key, { progress: 0, error: null })
    try {
      await uploadFile(certificationId, item.file, item.kind, (progress) => update(item.key, { progress }))
      update(item.key, { progress: 1 })
      uploaded++
    } catch (error) {
      update(item.key, { progress: null, error: errorMessage(error) })
      failed.push(item)
    }
  }
  return { uploaded, failed }
}

function usePicked() {
  const [picked, setPicked] = useState<PickedFile[]>([])
  const update = (key: number, change: Partial<PickedFile>) =>
    setPicked((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item)))
  return { picked, setPicked, update }
}

export function CertificationDialog({
  companyId,
  certification,
  uploads,
  storageUsed,
  onClose,
}: {
  companyId: string
  /** Given: change its details; none: add a new assessment (with documents) */
  certification?: Certification
  /** Whether this server takes uploads */
  uploads: boolean
  storageUsed: number
  onClose: () => void
}) {
  const id = useId()
  const create = useCreateCertification(companyId)
  const update = useUpdateCertification(companyId)
  const refresh = useRefreshCertifications(companyId)
  const [draft, setDraft] = useState<Draft>(() => (certification ? draftOf(certification) : EMPTY))
  const [errors, setErrors] = useState<Errors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const files = usePicked()
  const today = localToday()

  const set = (field: keyof Draft) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }))
    // A corrected field loses its message (the rest are checked again on submit)
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current))
  }
  const textInput = (field: keyof Draft, label: string, placeholder?: string, info?: ReactNode) => (
    <Field id={`${id}-${field}`} label={label} error={errors[field]} info={info}>
      <Input
        id={`${id}-${field}`}
        className="h-10"
        autoComplete="off"
        maxLength={CERTIFICATION_LIMITS.textLength}
        placeholder={placeholder}
        value={draft[field]}
        onChange={(event) => set(field)(event.target.value)}
        {...invalid(`${id}-${field}`, errors[field])}
      />
    </Field>
  )
  const dateInput = (field: 'assessedOn' | 'issuedOn' | 'validUntil', label: string, info?: ReactNode) => (
    <Field id={`${id}-${field}`} label={label} error={errors[field]} info={info}>
      <Input
        id={`${id}-${field}`}
        type="date"
        className="h-10"
        max={field === 'validUntil' ? undefined : today}
        value={draft[field]}
        onChange={(event) => set(field)(event.target.value)}
        {...invalid(`${id}-${field}`, errors[field])}
      />
    </Field>
  )

  async function submit(event: FormEvent) {
    event.preventDefault()
    setFailure(null)
    const checked = check(draft)
    if ('errors' in checked) {
      setErrors(checked.errors)
      // Take people to the field with the problem
      const field = Object.keys(checked.errors)[0]
      document.getElementById(`${id}-${field}`)?.focus()
      return
    }
    setErrors({})
    setSaving(true)
    try {
      if (certification) {
        await update.mutateAsync({ id: certification.id, revision: certification.revision, input: checked.input })
        toast.success('Saved the changes')
        onClose()
        return
      }
      const created = await create.mutateAsync(checked.input)
      const { uploaded, failed } = await uploadPicked(created.id, files.picked, files.update)
      if (uploaded) void refresh()
      if (failed.length) {
        toast.error(`Added the assessment, but ${failed.length === 1 ? 'one document' : `${failed.length} documents`} couldn't be uploaded`, {
          description: 'Use "Add documents" in its menu to try again.',
        })
      } else {
        toast.success(`Added the ${assessmentName(created)}`, {
          description: uploaded ? `${uploaded} ${uploaded === 1 ? 'document' : 'documents'} uploaded` : undefined,
        })
      }
      onClose()
    } catch (error) {
      setFailure(
        error instanceof ApiRequestError && error.code === 'certification_changed'
          ? 'Someone changed this assessment meanwhile. Close this window to see their changes, then try again.'
          : errorMessage(error),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        className="max-h-[92svh] overflow-y-auto sm:max-w-2xl"
        // Focus the dialog itself: the first focusable thing is an (i), whose tip would pop open (and take Escape)
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <form onSubmit={submit} noValidate className="grid min-w-0 grid-cols-1 gap-6">
          <DialogHeader>
            <DialogTitle>{certification ? 'Edit assessment' : 'Add a COSIRI assessment'}</DialogTitle>
            <DialogDescription>Copy the details from the certificate or the assessment report. Only the date is required.</DialogDescription>
          </DialogHeader>

          <Group title="Assessment">
            <Field
              id={`${id}-version`}
              label="Version"
              className="sm:col-span-2"
              info={
                <>
                  {COSIRI_VERSIONS.map((version) => (
                    <span key={version.id}>
                      {version.label}: {version.info}
                    </span>
                  ))}
                </>
              }
            >
              <div id={`${id}-version`} className="flex w-fit rounded-full border p-0.5" role="group" aria-label="Version">
                {COSIRI_VERSIONS.map((version) => (
                  <Button
                    key={version.id}
                    type="button"
                    size="sm"
                    variant={draft.version === version.id ? 'secondary' : 'ghost'}
                    className="h-8 rounded-full px-4"
                    aria-pressed={draft.version === version.id}
                    onClick={() => set('version')(version.id)}
                  >
                    {version.label}
                  </Button>
                ))}
              </div>
            </Field>
            {dateInput('assessedOn', 'Assessed on', 'The (last) day the assessor was on site.')}
            <Field id={`${id}-level`} label="Star level" error={errors.level} info="The star emblem on the certificate: the maturity level the company reached, 1 to 5 stars.">
              <Select value={draft.level === '' ? 'none' : draft.level} onValueChange={(value) => set('level')(value === 'none' ? '' : value)}>
                <SelectTrigger id={`${id}-level`} className="w-full data-[size=default]:h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not given</SelectItem>
                  {LEVEL_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id={`${id}-score`} label="Overall score" error={errors.score} info="The overall maturity score in the report, out of 5 (e.g. 3.25).">
              <Input
                id={`${id}-score`}
                inputMode="decimal"
                className="h-10"
                autoComplete="off"
                placeholder="Out of 5"
                value={draft.score}
                onChange={(event) => set('score')(event.target.value)}
                {...invalid(`${id}-score`, errors.score)}
              />
            </Field>
          </Group>

          <Group title="Certificate">
            {textInput('reference', 'Assessment number', 'As on the certificate', 'INCIT can confirm an official assessment by this number.')}
            {textInput('site', 'Site', 'e.g. Shah Alam plant')}
            {dateInput('issuedOn', 'Issued on')}
            {dateInput('validUntil', 'Valid until', 'Leave empty when the certificate gives no end date. Within 90 days of it, the assessment shows "Expires soon".')}
          </Group>

          <Group title="Assessor">
            {textInput('assessorName', 'Name')}
            {textInput('assessorId', 'Assessor ID', 'Certified COSIRI Assessor ID')}
            {textInput('assessorOrganisation', 'Organisation', undefined)}
          </Group>

          {!certification && uploads ? (
            <fieldset className="grid min-w-0 grid-cols-1 gap-3">
              <legend className="mb-3 text-sm font-semibold">Documents</legend>
              <FilePicker
                files={files.picked}
                slotsLeft={FILE_LIMITS.filesPerCertification}
                disabled={saving}
                onAdd={(chosen) => files.setPicked((list) => pickFiles(list, chosen, { used: storageUsed, existingKinds: [] }))}
                onChange={(key, kind) => files.update(key, { kind })}
                onRemove={(key) => files.setPicked((list) => list.filter((item) => item.key !== key))}
              />
            </fieldset>
          ) : null}

          <Field id={`${id}-notes`} label="Notes" error={errors.notes}>
            <Textarea
              id={`${id}-notes`}
              className="max-h-48 min-h-20 resize-none"
              maxLength={CERTIFICATION_LIMITS.notesLength}
              value={draft.notes}
              onChange={(event) => set('notes')(event.target.value)}
              {...invalid(`${id}-notes`, errors.notes)}
            />
          </Field>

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
              {saving ? (certification ? 'Saving...' : 'Adding...') : certification ? 'Save changes' : 'Add assessment'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AddFilesDialog({
  certification,
  storageUsed,
  onClose,
  onUploaded,
}: {
  certification: Certification
  storageUsed: number
  onClose: () => void
  onUploaded: () => void
}) {
  const files = usePicked()
  const [busy, setBusy] = useState(false)
  const ready = files.picked.filter((item) => !item.problem)

  async function upload() {
    setBusy(true)
    const { uploaded, failed } = await uploadPicked(certification.id, ready, files.update)
    setBusy(false)
    if (uploaded) onUploaded()
    if (failed.length === 0) {
      toast.success(`${uploaded} ${uploaded === 1 ? 'document' : 'documents'} uploaded`)
      onClose()
    } else {
      // Keep only the failed ones, with their messages, to try again or remove
      files.setPicked((list) => list.filter((item) => failed.some((failure) => failure.key === item.key)))
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <DialogHeader>
            <DialogTitle>Add documents</DialogTitle>
            <DialogDescription>To the {assessmentName(certification)}.</DialogDescription>
          </DialogHeader>
          <FilePicker
            files={files.picked}
            slotsLeft={FILE_LIMITS.filesPerCertification - certification.files.length}
            disabled={busy}
            onAdd={(chosen) =>
              files.setPicked((list) =>
                pickFiles(list, chosen, { used: storageUsed, existingKinds: certification.files.map((file) => file.kind) }),
              )
            }
            onChange={(key, kind) => files.update(key, { kind })}
            onRemove={(key) => files.setPicked((list) => list.filter((item) => item.key !== key))}
          />
          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" className="rounded-full" disabled={busy || ready.length === 0} onClick={() => void upload()}>
              {busy ? 'Uploading...' : ready.length > 1 ? `Upload ${ready.length} documents` : 'Upload'}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteCertificationDialog({ companyId, certification, onClose }: { companyId: string; certification: Certification; onClose: () => void }) {
  const remove = useDeleteCertification(companyId)
  const count = certification.files.length
  async function confirm() {
    try {
      await remove.mutateAsync(certification.id)
      toast.success(`Deleted the ${assessmentName(certification)}`)
      onClose()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this assessment for good?</AlertDialogTitle>
          <AlertDialogDescription>
            The {assessmentName(certification)}
            {count ? ` and its ${count === 1 ? 'document' : `${count} documents`}` : ''} will be deleted. This can&apos;t be undone; the
            history keeps a note of it.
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

export function RemoveFileDialog({
  companyId,
  certification,
  file,
  onClose,
}: {
  companyId: string
  certification: Certification
  file: CertificationFile
  onClose: () => void
}) {
  const remove = useDeleteFile(companyId)
  async function confirm() {
    try {
      await remove.mutateAsync({ certificationId: certification.id, fileId: file.id })
      toast.success(`Removed ${file.fileName}`)
      onClose()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this document?</AlertDialogTitle>
          <AlertDialogDescription>
            {file.fileName} ({FILE_KIND_LABELS[file.kind].toLowerCase()}) will be deleted for good from the {assessmentName(certification)}.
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
            {remove.isPending ? 'Removing...' : 'Remove'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
