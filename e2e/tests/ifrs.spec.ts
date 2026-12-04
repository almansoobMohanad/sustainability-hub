import { expect, test } from '../support/fixtures'

/*
  IFRS S1 and S2: reached from the sidebar (the test account is an Admin), a
  new report asks for the company's year end and a reason for each relief;
  a section is answered, written and approved; a change afterwards sends it
  back for checking; everything survives a reload; an Admin can delete it.
*/
test('start an IFRS report, answer and approve a section, then delete the report', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'IFRS S1 & S2' }).click()
  await page.waitForURL('**/reports/ifrs')

  await page.getByRole('button', { name: 'New report' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New report' })
  // The test company has no financial year end yet: December (the default) is saved with the report
  await expect(dialog.getByLabel('Your financial year ends in')).toContainText('December')
  await dialog.getByLabel('No Scope 3 emissions yet').check()
  await dialog.getByRole('button', { name: 'Start report' }).click()
  await expect(dialog.getByText('Give the reason; the report states it.')).toBeVisible()
  await dialog.getByLabel('Why the report uses it').fill('Our first two years of reporting.')
  await dialog.getByRole('button', { name: 'Start report' }).click()
  await page.waitForURL(/\/reports\/ifrs\/\d{4}/)
  await expect(page.getByText('0 of 12 sections approved')).toBeVisible()

  const sections = page.getByRole('navigation', { name: 'Report sections' })
  await sections.getByRole('link', { name: /Targets/ }).click()
  const hasTargets = page.getByRole('region', { name: 'Do you have climate targets?' })
  await hasTargets.getByLabel('No', { exact: true }).check()
  await page.getByLabel('Section text').fill('We have not set climate targets yet.')
  await expect(page.getByRole('article').getByText('Saved', { exact: true })).toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByText(/^Approved by E2E Tester/)).toBeVisible()
  await expect(page.getByText('1 of 12 sections approved')).toBeVisible()

  // Changing an answer afterwards: it has to be checked again
  await hasTargets.getByLabel('Yes', { exact: true }).check()
  await expect(page.getByText(/^Changed since E2E Tester approved it/)).toBeVisible({ timeout: 10_000 })
  await hasTargets.getByLabel('No', { exact: true }).check()
  await expect(page.getByText(/^Saved · edited by E2E Tester/)).toBeVisible({ timeout: 10_000 })

  await page.reload()
  await expect(page.getByRole('region', { name: 'Do you have climate targets?' }).getByLabel('No', { exact: true })).toBeChecked()
  await expect(page.getByLabel('Section text')).toHaveValue('We have not set climate targets yet.')
  await page.getByRole('button', { name: 'Approve again' }).click()
  await expect(page.getByText(/^Approved by E2E Tester/)).toBeVisible()

  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete report' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete report' }).click()
  await page.waitForURL('**/reports/ifrs')
  await expect(page.getByText('No reports yet')).toBeVisible()
})
