/*
  COSIRI assessments and their documents: the rules shared by the API (which
  enforces them) and the app (which shows them in the form).

  COSIRI is INCIT's Consumer Sustainability Industry Readiness Index
  (https://incit.org/what-we-do/cosiri/). An official assessment is done on
  site by a Certified COSIRI Assessor, either COSIRI-24 (all 24 dimensions) or
  COSIRI-10 (the 10 environmental ones). Each dimension is rated on six levels
  (0-5), rolled up into a star emblem (1-5 stars). INCIT can check an official
  assessment by its assessment number (https://incit.org/verify/). INCIT
  publishes no validity period, so "valid until" is optional.

  Built to take other certificates later: a certification has a programme
  ('cosiri' only for now), shared details (number, assessor, dates) and
  programme-specific ones (for COSIRI: version, star level, score).

  Ids stored in the database (programmes, versions, file kinds) must never be
  renamed.
*/

export const CERTIFICATION_PROGRAMMES = ['cosiri'] as const
export type CertificationProgramme = (typeof CERTIFICATION_PROGRAMMES)[number]

export const COSIRI_VERIFY_URL = 'https://incit.org/verify/'
export const COSIRI_INFO_URL = 'https://incit.org/what-we-do/cosiri/'

export const COSIRI_VERSIONS = [
  { id: 'cosiri_24', label: 'COSIRI-24', info: 'All 24 dimensions: strategy and risk, business processes, technology, and organisation and governance.' },
  { id: 'cosiri_10', label: 'COSIRI-10', info: 'The 10 environmental dimensions, such as emissions, resources, waste and the supply chain.' },
] as const
export type CosiriVersion = (typeof COSIRI_VERSIONS)[number]['id']

/** The six maturity levels; the star emblem shows the level as stars (0 = no star) */
export const COSIRI_LEVELS = [
  { level: 0, name: 'Undefined' },
  { level: 1, name: 'Reactive' },
  { level: 2, name: 'Developing' },
  { level: 3, name: 'Defined' },
  { level: 4, name: 'Managed' },
  { level: 5, name: 'Leading' },
] as const

export function isCosiriVersion(value: unknown): value is CosiriVersion {
  return COSIRI_VERSIONS.some((version) => version.id === value)
}

export function cosiriVersionLabel(version: string) {
  return COSIRI_VERSIONS.find((item) => item.id === version)?.label ?? version
}

/** "3 stars (Defined)" */
export function cosiriLevelText(level: number) {
  const name = COSIRI_LEVELS.find((item) => item.level === level)?.name ?? ''
  const stars = level === 0 ? 'No star' : level === 1 ? '1 star' : `${level} stars`
  return name ? `${stars} (${name})` : stars
}

export const FILE_KINDS = ['certificate', 'report', 'other'] as const
export type FileKind = (typeof FILE_KINDS)[number]

export const FILE_KIND_LABELS: Record<FileKind, string> = {
  certificate: 'Certificate',
  report: 'Assessment report',
  other: 'Other document',
}

export function isFileKind(value: unknown): value is FileKind {
  return (FILE_KINDS as readonly unknown[]).includes(value)
}

const MB = 1024 * 1024

export const FILE_LIMITS = {
  /** One file */
  maxBytes: 20 * MB,
  /** All of a company's files together (archived ones too) */
  companyBytes: 200 * MB,
  filesPerCertification: 10,
  nameLength: 200,
}

export const CERTIFICATION_LIMITS = {
  textLength: 200,
  notesLength: 2_000,
  /** Archived ones too */
  perCompany: 200,
}

/** Within this many days of "valid until": Expires soon */
export const EXPIRES_SOON_DAYS = 90

/** The file types accepted, with the extensions that go with them */
export const FILE_TYPES = {
  'application/pdf': { label: 'PDF', extensions: ['pdf'] },
  'image/png': { label: 'PNG', extensions: ['png'] },
  'image/jpeg': { label: 'JPEG', extensions: ['jpg', 'jpeg'] },
} as const
export type FileType = keyof typeof FILE_TYPES

export function isFileType(value: unknown): value is FileType {
  return typeof value === 'string' && Object.hasOwn(FILE_TYPES, value)
}

/** For a file input's accept attribute */
export const FILE_ACCEPT = Object.entries(FILE_TYPES)
  .flatMap(([type, { extensions }]) => [type, ...extensions.map((extension) => `.${extension}`)])
  .join(',')

/** The type a file name claims (browsers don't always report one) */
export function fileTypeFromName(name: string): FileType | null {
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  if (!extension) return null
  for (const [type, { extensions }] of Object.entries(FILE_TYPES)) {
    if ((extensions as readonly string[]).includes(extension)) return type as FileType
  }
  return null
}

/** How many first bytes fileTypeOf needs */
export const FILE_SIGNATURE_BYTES = 8

/**
 * What a file really is, from its first bytes (never from its name or what the
 * browser said): PDF "%PDF-", PNG's 8-byte signature, JPEG FF D8 FF.
 */
export function fileTypeOf(bytes: Uint8Array): FileType | null {
  const starts = (signature: number[]) => signature.every((byte, index) => bytes[index] === byte)
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg'
  return null
}

/**
 * A file name safe to store and to send back in a download: no folders,
 * control characters or characters Windows refuses; not empty; not too long
 * (the extension is kept).
 */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  let clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')
  if (clean.length > FILE_LIMITS.nameLength) {
    const extension = clean.match(/\.[a-z0-9]{1,5}$/i)?.[0] ?? ''
    clean = clean.slice(0, FILE_LIMITS.nameLength - extension.length).trimEnd() + extension
  }
  return clean || 'document'
}

/** "1.2 MB", "350 KB" */
export function fileSizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`
}

/** Why a file can't be uploaded, or null. `companyUsed` = bytes the company already uses */
export function fileProblem(file: { name: string; size: number; type: string | null }, companyUsed: number) {
  if (file.size === 0) return 'This file is empty.'
  if (file.size > FILE_LIMITS.maxBytes) return `This file is ${fileSizeText(file.size)}; the most is ${fileSizeText(FILE_LIMITS.maxBytes)}.`
  if (!isFileType(file.type)) return 'Only PDF, PNG and JPEG files can be uploaded.'
  if (companyUsed + file.size > FILE_LIMITS.companyBytes) {
    return `Your company's documents would use more than ${fileSizeText(FILE_LIMITS.companyBytes)}. Delete old documents first.`
  }
  return null
}

export type CertificationStatus = 'valid' | 'expires_soon' | 'expired' | 'no_end_date'

/** Adds days to a YYYY-MM-DD date (UTC, so no time zone shifts) */
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** From "valid until" and today (both YYYY-MM-DD); valid on its last day */
export function certificationStatus(validUntil: string | null, today: string): CertificationStatus {
  if (!validUntil) return 'no_end_date'
  if (validUntil < today) return 'expired'
  if (validUntil <= addDays(today, EXPIRES_SOON_DAYS)) return 'expires_soon'
  return 'valid'
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** What a COSIRI assessment records (what the form sends; null = not given) */
export type CosiriInput = {
  version: CosiriVersion
  /** The star level, 0-5 */
  level: number | null
  /** The overall maturity score, 0-5 with up to 2 decimals */
  score: number | null
  /** INCIT's assessment number */
  reference: string | null
  /** Which site or factory was assessed */
  site: string | null
  assessorName: string | null
  /** The Certified COSIRI Assessor's ID */
  assessorId: string | null
  /** The assessor's company or body */
  assessorOrganisation: string | null
  /** The (last) day of the assessment */
  assessedOn: string
  issuedOn: string | null
  validUntil: string | null
  notes: string | null
}

export const COSIRI_TEXT_FIELDS = ['reference', 'site', 'assessorName', 'assessorId', 'assessorOrganisation'] as const

/**
 * The first problem with an assessment's details, as a field and a message
 * people can act on, or null. `today` = YYYY-MM-DD.
 */
export function cosiriProblem(input: CosiriInput, today: string): { field: keyof CosiriInput; message: string } | null {
  if (!isCosiriVersion(input.version)) return { field: 'version', message: 'Choose COSIRI-24 or COSIRI-10.' }
  if (input.level !== null && !(Number.isInteger(input.level) && input.level >= 0 && input.level <= 5)) {
    return { field: 'level', message: 'The star level is 0 to 5.' }
  }
  if (input.score !== null) {
    if (!Number.isFinite(input.score) || input.score < 0 || input.score > 5) {
      return { field: 'score', message: 'The score is between 0 and 5.' }
    }
    if (Math.round(input.score * 100) !== input.score * 100) return { field: 'score', message: 'Use at most 2 decimals.' }
  }
  for (const field of COSIRI_TEXT_FIELDS) {
    const value = input[field]
    if (value !== null && value.length > CERTIFICATION_LIMITS.textLength) {
      return { field, message: `At most ${CERTIFICATION_LIMITS.textLength} characters.` }
    }
  }
  if (input.notes !== null && input.notes.length > CERTIFICATION_LIMITS.notesLength) {
    return { field: 'notes', message: `At most ${CERTIFICATION_LIMITS.notesLength.toLocaleString('en-GB')} characters.` }
  }
  if (!isIsoDate(input.assessedOn)) return { field: 'assessedOn', message: 'Enter the date of the assessment.' }
  if (input.assessedOn > today) return { field: 'assessedOn', message: "The assessment can't be in the future." }
  if (input.issuedOn !== null) {
    if (!isIsoDate(input.issuedOn)) return { field: 'issuedOn', message: 'Enter a valid date.' }
    if (input.issuedOn > today) return { field: 'issuedOn', message: "The issue date can't be in the future." }
    if (input.issuedOn < input.assessedOn) return { field: 'issuedOn', message: "It can't be issued before the assessment." }
  }
  if (input.validUntil !== null) {
    if (!isIsoDate(input.validUntil)) return { field: 'validUntil', message: 'Enter a valid date.' }
    if (input.validUntil < (input.issuedOn ?? input.assessedOn)) {
      return { field: 'validUntil', message: input.issuedOn ? "It can't end before the issue date." : "It can't end before the assessment." }
    }
  }
  return null
}
