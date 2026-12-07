import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Archive, Award, ChevronDown, Download, ExternalLink, FileImage, FileText, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import { Button } from '@hub/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hub/ui/components/dropdown-menu'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { cn } from '@hub/ui/lib/utils'
import {
  COSIRI_INFO_URL,
  COSIRI_VERIFY_URL,
  FILE_KIND_LABELS,
  FILE_LIMITS,
  certificationStatus,
  fileSizeText,
  type CertificationStatus,
} from '@hub/shared/certifications'
import { can } from '@hub/shared/permissions'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageTitle } from '@/components/page-layout'
import { useMe } from '@/features/company/me'
import { useLoadMore } from '@/hooks/use-load-more'
import { errorMessage } from '@/lib/api'
import { AddFilesDialog, CertificationDialog, DeleteCertificationDialog, RemoveFileDialog } from './certification-dialogs'
import { STATUS_STYLE, assessmentName, assessmentTitle, dateText, localToday } from './format'
import { CertificationHistorySheet } from './history-sheet'
import {
  certificationsQueryOptions,
  fileUrl,
  useArchiveCertification,
  useRefreshCertifications,
  type Certification,
  type CertificationFile,
} from './queries'

/*
  COSIRI: the company's COSIRI assessments, each with its certificate,
  assessment report and other documents. Everyone in the company sees them and
  opens or downloads the documents; Admins and Managers add and change them and
  archive old ones (e.g. after a renewal); only Admins delete for good.

  Status comes from "valid until" (in the person's own time zone): Valid,
  Expires soon (90 days), Expired, or No end date. Files are checked by the
  API after each upload; nothing about them is in the browser's cache except
  their names.
*/

type OpenDialog =
  | { kind: 'add' }
  | { kind: 'edit' | 'files' | 'delete'; certification: Certification }
  | { kind: 'remove-file'; certification: Certification; file: CertificationFile }

export function CosiriPage() {
  const me = useMe()
  const company = me.company!
  const canManage = can(me.role, 'certifications', 'update')
  const canDelete = can(me.role, 'certifications', 'delete')
  const [dialog, setDialog] = useState<OpenDialog | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const closeDialog = () => setDialog(null)
  const refresh = useRefreshCertifications(company.id)
  const archive = useArchiveCertification(company.id)

  const current = useInfiniteQuery(certificationsQueryOptions(company.id, false))
  const archived = useInfiniteQuery({ ...certificationsQueryOptions(company.id, true), enabled: showArchived })
  const first = current.data?.pages[0]
  const counts = first?.counts ?? { current: 0, archived: 0 }
  const uploads = first?.uploads ?? true
  const storage = first?.storage ?? { used: 0, limit: FILE_LIMITS.companyBytes }
  const items = current.data?.pages.flatMap((page) => page.items) ?? []
  const archivedItems = archived.data?.pages.flatMap((page) => page.items) ?? []
  const today = localToday()

  const endRef = useLoadMore({
    hasMore: Boolean(current.hasNextPage),
    loading: current.isFetchingNextPage,
    loadMore: () => void current.fetchNextPage(),
  })

  async function setArchived(certification: Certification, value: boolean) {
    try {
      await archive.mutateAsync({ id: certification.id, archive: value })
      toast.success(value ? `Archived the ${assessmentName(certification)}` : `Restored the ${assessmentName(certification)}`, {
        action: { label: 'Undo', onClick: () => void archive.mutateAsync({ id: certification.id, archive: !value }).catch((error) => toast.error(errorMessage(error))) },
      })
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  function rowMenu(certification: Certification) {
    if (!canManage) return null
    const isArchived = Boolean(certification.archivedAt)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label={`Actions for the ${assessmentName(certification)}`}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {isArchived ? (
            <>
              <DropdownMenuItem disabled={archive.isPending} onSelect={() => void setArchived(certification, false)}>
                Restore
              </DropdownMenuItem>
              {canDelete ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDialog({ kind: 'delete', certification })}>
                    Delete for good...
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => setDialog({ kind: 'edit', certification })}>Edit details...</DropdownMenuItem>
              {uploads ? (
                <DropdownMenuItem
                  disabled={certification.files.length >= FILE_LIMITS.filesPerCertification}
                  onSelect={() => setDialog({ kind: 'files', certification })}
                >
                  Add documents...
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={archive.isPending} onSelect={() => void setArchived(certification, true)}>
                Archive
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <>
      <PageHeader title="COSIRI" />
      <PageBody className="max-w-5xl">
        <PageTitle
          title="COSIRI"
          info={
            <>
              <span>
                Your company&apos;s COSIRI assessments (INCIT&apos;s Consumer Sustainability Industry Readiness Index), with the certificate,
                the assessment report and other documents. Everyone in {company.name} can see and download them.
              </span>
              <span>
                {canManage
                  ? 'When a certificate is renewed, add the new assessment and archive the old one.'
                  : 'Admins and Managers add and update them.'}
              </span>
            </>
          }
          actions={
            <>
              <CertificationHistorySheet companyId={company.id} />
              {canManage ? (
                <Button className="h-9 rounded-full px-3 sm:px-4" onClick={() => setDialog({ kind: 'add' })}>
                  <Plus aria-hidden />
                  Add assessment
                </Button>
              ) : null}
            </>
          }
        />

        <div className="overflow-hidden rounded-xl border">
          {current.isPending ? (
            <div className="space-y-3 p-4" aria-label="Loading assessments">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : current.isError ? (
            <p role="alert" className="p-4 text-sm text-destructive">
              {errorMessage(current.error)}
            </p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
              <span className="flex size-10 items-center justify-center rounded-full bg-muted">
                <Award className="size-5 text-muted-foreground" aria-hidden />
              </span>
              <p className="font-medium">{counts.archived ? 'No current COSIRI assessment' : 'No COSIRI assessment yet'}</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                {counts.archived
                  ? 'Earlier assessments are under Archived below.'
                  : canManage
                    ? 'Add your assessment with its certificate and report, so everyone in the company can find them.'
                    : 'An Admin or Manager adds the company’s COSIRI certificate and report here.'}
              </p>
              {canManage ? (
                <Button className="mt-1 rounded-full" onClick={() => setDialog({ kind: 'add' })}>
                  <Plus aria-hidden />
                  Add assessment
                </Button>
              ) : null}
            </div>
          ) : (
            <ul className="divide-y">
              {items.map((certification) => (
                <CertificationRow
                  key={certification.id}
                  certification={certification}
                  status={certificationStatus(certification.validUntil, today)}
                  menu={rowMenu(certification)}
                  canDeleteFiles={canDelete}
                  onRemoveFile={(file) => setDialog({ kind: 'remove-file', certification, file })}
                  onAddFiles={canManage && uploads ? () => setDialog({ kind: 'files', certification }) : undefined}
                />
              ))}
            </ul>
          )}
          {current.hasNextPage ? (
            <div ref={endRef} className="border-t p-3">
              <Button variant="outline" size="sm" className="rounded-full" disabled={current.isFetchingNextPage} onClick={() => void current.fetchNextPage()}>
                {current.isFetchingNextPage ? 'Loading...' : 'Load more'}
              </Button>
            </div>
          ) : null}
        </div>

        {counts.archived > 0 ? (
          <section aria-labelledby="archived-heading" className="overflow-hidden rounded-xl border">
            <h3 id="archived-heading" className="bg-muted/40 text-xs font-medium text-muted-foreground">
              <button
                type="button"
                className="flex w-full items-center gap-2 px-4 py-2 text-left"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((value) => !value)}
              >
                <Archive className="size-3.5" aria-hidden />
                <span className="text-foreground">Archived</span>
                <span className="hidden sm:inline">old and replaced assessments</span>
                <span className="ml-auto tabular-nums">{counts.archived}</span>
                <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', showArchived && 'rotate-180')} aria-hidden />
              </button>
            </h3>
            {showArchived ? (
              archived.isPending ? (
                <div className="border-t p-4">
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : archived.isError ? (
                <p role="alert" className="border-t p-4 text-sm text-destructive">
                  {errorMessage(archived.error)}
                </p>
              ) : (
                <>
                  <ul className="divide-y border-t">
                    {archivedItems.map((certification) => (
                      <CertificationRow
                        key={certification.id}
                        certification={certification}
                        status={null}
                        menu={rowMenu(certification)}
                        canDeleteFiles={false}
                        onRemoveFile={() => {}}
                      />
                    ))}
                  </ul>
                  {archived.hasNextPage ? (
                    <div className="border-t p-3">
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        disabled={archived.isFetchingNextPage}
                        onClick={() => void archived.fetchNextPage()}
                      >
                        {archived.isFetchingNextPage ? 'Loading...' : 'Load more'}
                      </Button>
                    </div>
                  ) : null}
                </>
              )
            ) : null}
          </section>
        ) : null}

        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          {uploads ? (
            <p>
              Documents use {fileSizeText(storage.used)} of {fileSizeText(storage.limit)}.
            </p>
          ) : (
            <p>File uploads aren&apos;t set up on this server, so documents can&apos;t be added yet.</p>
          )}
          <p>
            INCIT can confirm an official assessment by its number or QR code:{' '}
            <a href={COSIRI_VERIFY_URL} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              check with INCIT
            </a>
            . About COSIRI:{' '}
            <a href={COSIRI_INFO_URL} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              incit.org
            </a>
            .
          </p>
        </div>
      </PageBody>

      {dialog?.kind === 'add' ? (
        <CertificationDialog companyId={company.id} uploads={uploads} storageUsed={storage.used} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === 'edit' ? (
        <CertificationDialog
          companyId={company.id}
          certification={dialog.certification}
          uploads={uploads}
          storageUsed={storage.used}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'files' ? (
        <AddFilesDialog certification={dialog.certification} storageUsed={storage.used} onClose={closeDialog} onUploaded={() => void refresh()} />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteCertificationDialog companyId={company.id} certification={dialog.certification} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === 'remove-file' ? (
        <RemoveFileDialog companyId={company.id} certification={dialog.certification} file={dialog.file} onClose={closeDialog} />
      ) : null}
    </>
  )
}

function StatusPill({ status }: { status: CertificationStatus }) {
  const style = STATUS_STYLE[status]
  const Icon = style.icon
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', style.pill)}>
      <Icon className={cn('size-3.5', style.iconClass)} strokeWidth={2.5} aria-hidden />
      {style.label}
    </span>
  )
}

function Stars({ level }: { level: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden>
      {Array.from({ length: 5 }, (_, index) => (
        <Star
          key={index}
          className={cn('size-3.5', index < level ? 'fill-emerald-600 text-emerald-600 dark:fill-emerald-400 dark:text-emerald-400' : 'text-muted-foreground/40')}
        />
      ))}
    </span>
  )
}

function CertificationRow({
  certification,
  status,
  menu,
  canDeleteFiles,
  onRemoveFile,
  onAddFiles,
}: {
  certification: Certification
  /** null for archived ones (their status no longer matters) */
  status: CertificationStatus | null
  menu: React.ReactNode
  canDeleteFiles: boolean
  onRemoveFile: (file: CertificationFile) => void
  onAddFiles?: () => void
}) {
  const facts = [
    `Assessed ${dateText(certification.assessedOn)}`,
    certification.validUntil ? `valid until ${dateText(certification.validUntil)}` : null,
    certification.reference ? `No. ${certification.reference}` : null,
    certification.site,
  ].filter(Boolean)
  const assessor = [
    certification.assessorName,
    certification.assessorId ? `ID ${certification.assessorId}` : null,
    certification.assessorOrganisation,
  ].filter(Boolean)
  const archivedBy = certification.archivedAt
    ? `Archived ${new Date(certification.archivedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}${certification.archivedBy ? ` by ${certification.archivedBy.name}` : ''}`
    : null

  return (
    <li className="flex flex-col gap-3 px-4 py-4">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="font-medium">{assessmentTitle(certification)}</h4>
            {certification.level !== null && certification.level > 0 ? <Stars level={certification.level} /> : null}
            {status ? <StatusPill status={status} /> : null}
          </div>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{facts.join(' · ')}</p>
          {assessor.length || certification.score !== null ? (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {[certification.score !== null ? `Score ${certification.score} out of 5` : null, assessor.length ? `Assessor: ${assessor.join(', ')}` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null}
          {certification.notes ? <p className="text-sm whitespace-pre-line [overflow-wrap:anywhere]">{certification.notes}</p> : null}
          {archivedBy ? <p className="text-xs text-muted-foreground">{archivedBy}</p> : null}
        </div>
        {menu}
      </div>

      {certification.files.length > 0 ? (
        <ul className="flex flex-col gap-1.5" aria-label={`Documents of the ${assessmentName(certification)}`}>
          {certification.files.map((file) => {
            const Icon = file.contentType.startsWith('image/') ? FileImage : FileText
            return (
              <li key={file.id} className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/40 py-1 pr-1 pl-3">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <a
                  href={fileUrl(certification.id, file.id, true)}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 truncate text-sm font-medium underline-offset-4 hover:underline"
                  title={`Open ${file.fileName}`}
                >
                  {file.fileName}
                </a>
                <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                  {FILE_KIND_LABELS[file.kind]} · {fileSizeText(file.size)}
                </span>
                <span className="ml-auto flex shrink-0 items-center">
                  <Button asChild variant="ghost" size="icon" className="size-8 text-muted-foreground">
                    <a href={fileUrl(certification.id, file.id, true)} target="_blank" rel="noreferrer" aria-label={`Open ${file.fileName} in a new tab`}>
                      <ExternalLink aria-hidden />
                    </a>
                  </Button>
                  <Button asChild variant="ghost" size="icon" className="size-8 text-muted-foreground">
                    <a href={fileUrl(certification.id, file.id, false)} aria-label={`Download ${file.fileName}`}>
                      <Download aria-hidden />
                    </a>
                  </Button>
                  {canDeleteFiles ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${file.fileName}`}
                      onClick={() => onRemoveFile(file)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  ) : null}
                </span>
              </li>
            )
          })}
        </ul>
      ) : onAddFiles ? (
        <div>
          <Button variant="outline" size="sm" className="rounded-full" onClick={onAddFiles}>
            <Plus aria-hidden />
            Add the certificate or report
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No documents uploaded.</p>
      )}
    </li>
  )
}
