import { useRef, useState, type DragEvent } from 'react'
import { FileText, Upload, X } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hub/ui/components/select'
import { cn } from '@hub/ui/lib/utils'
import {
  FILE_ACCEPT,
  FILE_KINDS,
  FILE_KIND_LABELS,
  FILE_LIMITS,
  fileSizeText,
  type FileKind,
} from '@hub/shared/certifications'
import type { PickedFile } from './picked-files'

/*
  Choosing documents to upload: drop them or choose them, then say what each
  one is (certificate, assessment report, other). Problems the app can see
  before uploading (empty, over 20 MB, not PDF/PNG/JPEG, the company's 200 MB)
  are shown at once; the API checks every file again after the upload.
*/

export function FilePicker({
  files,
  onAdd,
  onChange,
  onRemove,
  slotsLeft,
  disabled,
}: {
  files: PickedFile[]
  onAdd: (files: File[]) => void
  onChange: (key: number, kind: FileKind) => void
  onRemove: (key: number) => void
  /** How many more files the assessment can have */
  slotsLeft: number
  disabled?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const full = files.length >= slotsLeft

  function drop(event: DragEvent) {
    event.preventDefault()
    setDragging(false)
    if (!disabled && !full) onAdd([...event.dataTransfer.files].slice(0, slotsLeft - files.length))
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
        className={cn(
          'flex flex-wrap items-center gap-3 rounded-xl border border-dashed px-4 py-4 transition-colors motion-reduce:transition-none',
          dragging ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/30' : 'bg-muted/20',
        )}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-background ring-1 ring-border">
          <Upload className="size-4 text-muted-foreground" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 basis-48 text-sm">
          <p className="font-medium">{full ? `${FILE_LIMITS.filesPerCertification} files at most` : 'Drop PDF, PNG or JPEG files here'}</p>
          <p className="text-muted-foreground">Up to {fileSizeText(FILE_LIMITS.maxBytes)} each</p>
        </div>
        <Button type="button" variant="outline" className="rounded-full" disabled={disabled || full} onClick={() => input.current?.click()}>
          Choose files
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          accept={FILE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-label="Documents to upload"
          onChange={(event) => {
            const chosen = [...(event.target.files ?? [])].slice(0, slotsLeft - files.length)
            event.target.value = ''
            if (chosen.length) onAdd(chosen)
          }}
        />
      </div>

      {files.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-xl border" aria-label="Chosen documents">
          {files.map((item) => (
            <li key={item.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-medium" title={item.file.name}>
                  {item.file.name}
                </p>
                <p className={cn('text-xs', item.problem || item.error ? 'text-destructive' : 'text-muted-foreground')}>
                  {item.problem ??
                    item.error ??
                    (item.progress !== null
                      ? item.progress >= 1
                        ? 'Uploaded'
                        : `Uploading ${Math.round(item.progress * 100)}%`
                      : fileSizeText(item.file.size))}
                </p>
              </div>
              {item.problem ? null : (
                <Select value={item.kind} disabled={disabled} onValueChange={(value) => onChange(item.key, value as FileKind)}>
                  <SelectTrigger aria-label={`What ${item.file.name} is`} className="h-8 w-44 rounded-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FILE_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {FILE_KIND_LABELS[kind]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0 text-muted-foreground"
                disabled={disabled}
                aria-label={`Remove ${item.file.name}`}
                onClick={() => onRemove(item.key)}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
