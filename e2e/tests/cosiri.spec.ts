import { readFileSync } from 'node:fs'
import { expect, test } from '../support/fixtures'

/*
  COSIRI: an Admin adds an assessment with its certificate (uploaded to file
  storage, checked by the API), sees its status, downloads the certificate,
  then archives and deletes it for good. In CI the server stores files in a
  folder (FILE_STORAGE=disk); the live site uses Supabase Storage.
*/
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

test('add a COSIRI assessment with its certificate, download it, archive and delete it', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'COSIRI' }).click()
  await page.waitForURL('**/reports/cosiri')

  await page.getByRole('button', { name: 'Add assessment' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Add a COSIRI assessment' })
  await dialog.getByLabel('Assessed on', { exact: true }).fill('2025-06-10')
  await dialog.getByLabel('Star level', { exact: true }).click()
  await page.getByRole('option', { name: '4 stars (Managed)' }).click()
  await dialog.getByLabel('Assessment number', { exact: true }).fill('COS-E2E-1')
  await dialog.getByLabel('Valid until', { exact: true }).fill('2020-06-10')
  // Valid until before the assessment: refused, with the reason at the field
  await dialog.getByRole('button', { name: 'Add assessment' }).click()
  await expect(dialog.getByText("It can't end before the assessment.")).toBeVisible()
  await dialog.getByLabel('Valid until', { exact: true }).fill('2025-12-31')

  await dialog.getByLabel('Documents to upload').setInputFiles({ name: 'COSIRI certificate.pdf', mimeType: 'application/pdf', buffer: PDF })
  await expect(dialog.getByRole('combobox', { name: 'What COSIRI certificate.pdf is' })).toHaveText('Certificate')
  await dialog.getByRole('button', { name: 'Add assessment' }).click()
  await expect(page.getByText('1 document uploaded')).toBeVisible()

  const title = page.getByRole('heading', { name: 'COSIRI-24 · 4 stars (Managed)' })
  await expect(title).toBeVisible()
  await expect(page.getByText('Expired', { exact: true })).toBeVisible()

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download COSIRI certificate.pdf' }).click(),
  ])
  expect(download.suggestedFilename()).toBe('COSIRI certificate.pdf')
  expect(readFileSync(await download.path()).equals(PDF)).toBe(true)

  await page.getByRole('button', { name: /^Actions for the COSIRI-24/ }).click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(page.getByText('No current COSIRI assessment')).toBeVisible()
  await page.getByRole('button', { name: /Archived/ }).click()
  await expect(title).toBeVisible()
  await page.getByRole('button', { name: /^Actions for the COSIRI-24/ }).click()
  await page.getByRole('menuitem', { name: 'Delete for good...' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete for good' }).click()
  await expect(page.getByText(/^Deleted the COSIRI-24/)).toBeVisible()
  await expect(title).toHaveCount(0)
})
