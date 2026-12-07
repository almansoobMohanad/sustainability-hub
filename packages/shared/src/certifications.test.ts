import { describe, expect, test } from 'vitest'
import {
  FILE_LIMITS,
  addDays,
  certificationStatus,
  cleanFileName,
  cosiriLevelText,
  cosiriProblem,
  fileProblem,
  fileSizeText,
  fileTypeFromName,
  fileTypeOf,
  isIsoDate,
  type CosiriInput,
} from './certifications'

const bytes = (...values: number[]) => new Uint8Array(values)
// ASCII only (this package has no TextEncoder types)
const text = (value: string) => bytes(...[...value].map((character) => character.charCodeAt(0)))

describe('what a file really is (from its first bytes)', () => {
  test('PDF, PNG and JPEG', () => {
    expect(fileTypeOf(text('%PDF-1.7\n'))).toBe('application/pdf')
    expect(fileTypeOf(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png')
    expect(fileTypeOf(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg')
  })

  test('anything else, whatever its name says', () => {
    expect(fileTypeOf(text('<html><script>'))).toBeNull()
    expect(fileTypeOf(bytes(0x50, 0x4b, 0x03, 0x04))).toBeNull() // a Word or Excel file (zip)
    expect(fileTypeOf(text('%PDF'))).toBeNull() // too short to be sure
    expect(fileTypeOf(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull()
    expect(fileTypeOf(new Uint8Array())).toBeNull()
  })

  test('the type a name claims', () => {
    expect(fileTypeFromName('Certificate.PDF')).toBe('application/pdf')
    expect(fileTypeFromName('scan.jpeg')).toBe('image/jpeg')
    expect(fileTypeFromName('report.docx')).toBeNull()
    expect(fileTypeFromName('no-extension')).toBeNull()
  })
})

describe('file names and sizes', () => {
  test('folders, control characters and forbidden characters are removed', () => {
    expect(cleanFileName('C:\\Users\\me\\COSIRI report.pdf')).toBe('COSIRI report.pdf')
    expect(cleanFileName('../../etc/passwd')).toBe('passwd')
    expect(cleanFileName('a\u0000b\nc<>:"|?*.pdf')).toBe('abc.pdf')
    expect(cleanFileName('...hidden.pdf')).toBe('hidden.pdf')
    expect(cleanFileName('  ')).toBe('document')
  })

  test('long names keep their extension', () => {
    const name = cleanFileName(`${'x'.repeat(300)}.pdf`)
    expect(name).toHaveLength(FILE_LIMITS.nameLength)
    expect(name.endsWith('.pdf')).toBe(true)
  })

  test('sizes read naturally', () => {
    expect(fileSizeText(500)).toBe('500 bytes')
    expect(fileSizeText(350 * 1024)).toBe('350 KB')
    expect(fileSizeText(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(fileSizeText(20 * 1024 * 1024)).toBe('20 MB')
  })

  test('what can be uploaded', () => {
    const pdf = { name: 'a.pdf', size: 1000, type: 'application/pdf' }
    expect(fileProblem(pdf, 0)).toBeNull()
    expect(fileProblem({ ...pdf, size: 0 }, 0)).toMatch(/empty/)
    expect(fileProblem({ ...pdf, size: FILE_LIMITS.maxBytes + 1 }, 0)).toMatch(/the most is 20 MB/)
    expect(fileProblem({ ...pdf, type: 'text/html' }, 0)).toMatch(/Only PDF/)
    expect(fileProblem({ ...pdf, type: null }, 0)).toMatch(/Only PDF/)
    expect(fileProblem(pdf, FILE_LIMITS.companyBytes - 1000)).toBeNull()
    expect(fileProblem(pdf, FILE_LIMITS.companyBytes - 999)).toMatch(/more than 200 MB/)
  })
})

describe('status from "valid until"', () => {
  test('valid, expires soon, expired, no end date', () => {
    const today = '2026-12-07'
    expect(certificationStatus(null, today)).toBe('no_end_date')
    expect(certificationStatus('2026-12-06', today)).toBe('expired')
    expect(certificationStatus('2026-12-07', today)).toBe('expires_soon') // valid on its last day
    expect(certificationStatus(addDays(today, 90), today)).toBe('expires_soon')
    expect(certificationStatus(addDays(today, 91), today)).toBe('valid')
  })

  test('dates', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-1-5')).toBe(false)
    expect(isIsoDate('2026-01-05')).toBe(true)
  })
})

describe('COSIRI details', () => {
  const today = '2026-12-07'
  const valid: CosiriInput = {
    version: 'cosiri_24',
    level: 3,
    score: 3.25,
    reference: 'COS-2026-0012',
    site: 'Shah Alam plant',
    assessorName: 'A. Assessor',
    assessorId: 'CCA-123',
    assessorOrganisation: 'Example Assessors Sdn Bhd',
    assessedOn: '2026-11-20',
    issuedOn: '2026-12-01',
    validUntil: '2028-12-01',
    notes: null,
  }

  test('a complete assessment, and the least it needs', () => {
    expect(cosiriProblem(valid, today)).toBeNull()
    const least: CosiriInput = {
      ...valid,
      level: null,
      score: null,
      reference: null,
      site: null,
      assessorName: null,
      assessorId: null,
      assessorOrganisation: null,
      issuedOn: null,
      validUntil: null,
    }
    expect(cosiriProblem(least, today)).toBeNull()
  })

  test.each([
    [{ version: 'cosiri_5' }, 'version'],
    [{ level: 6 }, 'level'],
    [{ level: 2.5 }, 'level'],
    [{ score: 5.01 }, 'score'],
    [{ score: -1 }, 'score'],
    [{ score: 3.333 }, 'score'],
    [{ reference: 'x'.repeat(201) }, 'reference'],
    [{ notes: 'x'.repeat(2001) }, 'notes'],
    [{ assessedOn: '2026-12-08' }, 'assessedOn'],
    [{ assessedOn: '20-11-2026' }, 'assessedOn'],
    [{ issuedOn: '2026-11-19' }, 'issuedOn'],
    [{ issuedOn: '2026-12-08' }, 'issuedOn'],
    [{ validUntil: '2026-11-30' }, 'validUntil'],
  ])('%o is refused (%s)', (change, field) => {
    expect(cosiriProblem({ ...valid, ...change } as CosiriInput, today)?.field).toBe(field)
  })

  test('valid until may be in the past (an old certificate) and is compared with the assessment without an issue date', () => {
    expect(cosiriProblem({ ...valid, assessedOn: '2020-01-10', issuedOn: null, validUntil: '2022-01-10' }, today)).toBeNull()
    expect(cosiriProblem({ ...valid, issuedOn: null, validUntil: '2026-11-19' }, today)?.field).toBe('validUntil')
  })

  test('star levels read naturally', () => {
    expect(cosiriLevelText(0)).toBe('No star (Undefined)')
    expect(cosiriLevelText(1)).toBe('1 star (Reactive)')
    expect(cosiriLevelText(3)).toBe('3 stars (Defined)')
  })
})
