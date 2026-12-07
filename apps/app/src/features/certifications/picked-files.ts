import { fileProblem, fileTypeFromName, isFileType, type FileKind } from '@hub/shared/certifications'

/* The documents chosen in the file picker (file-picker.tsx), before and while they upload */

export type PickedFile = { key: number; file: File; kind: FileKind; problem: string | null; progress: number | null; error: string | null }

let nextKey = 1

/** The kind a new file probably is: the certificate first, then the report, then other */
function likelyKind(taken: FileKind[]): FileKind {
  if (!taken.includes('certificate')) return 'certificate'
  if (!taken.includes('report')) return 'report'
  return 'other'
}

/** Adds files to a list, checking each against the company's remaining space */
export function pickFiles(current: PickedFile[], files: File[], { used, existingKinds }: { used: number; existingKinds: FileKind[] }) {
  const list = [...current]
  for (const file of files) {
    const type = isFileType(file.type) ? file.type : fileTypeFromName(file.name)
    const before = list.reduce((sum, item) => sum + (item.problem ? 0 : item.file.size), used)
    const kinds = [...existingKinds, ...list.map((item) => item.kind)]
    list.push({
      key: nextKey++,
      file,
      kind: likelyKind(kinds),
      problem: fileProblem({ name: file.name, size: file.size, type }, before),
      progress: null,
      error: null,
    })
  }
  return list
}
