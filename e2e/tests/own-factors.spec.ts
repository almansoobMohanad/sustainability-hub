import { expect, test, toast } from '../support/fixtures'
import { month } from '../support/settings'

/*
  The company's own factors: add a source of its own, change its factor (with
  the history), use it for an entry that shows the factor and its reference,
  set an own factor for a built-in source and remove it again, then archive and
  restore the own source. The entry stays Pending, so reports don't count it.
  Along the way: two years at once, and a click outside a pop-up doesn't close it.
*/
const NAME = 'Welding gas'
const THIS_YEAR = Number(month().slice(0, 4))

test('add an own source and factor, use it, archive and restore it', async ({ page }) => {
  await page.goto('/settings/sources')
  await page.getByRole('button', { name: 'Create own source' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Create own source' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Create source' }).click()
  await expect(dialog.getByText('Enter a name')).toBeVisible() // nothing is sent until it's complete
  await dialog.getByLabel('Name').fill(NAME)
  await dialog.getByLabel('Category').fill('Process gases')
  await dialog.getByLabel('Unit').fill('kg')
  await dialog.getByLabel('Factor', { exact: true }).fill('2')
  // A second year in the same go (it starts at the year before)
  await dialog.getByRole('button', { name: 'Add another year' }).click()
  await dialog.getByLabel(`Factor for ${THIS_YEAR - 1}`).fill('1')
  await dialog.getByLabel('Reference').fill('Supplier certificate A')
  // A stray click outside keeps everything typed
  await page.mouse.click(5, 5)
  await expect(dialog.getByLabel('Reference')).toHaveValue('Supplier certificate A')
  await dialog.getByRole('button', { name: 'Create source' }).click()
  await expect(toast(page, `Added ${NAME}`)).toBeVisible()

  const row = page.locator('main li').filter({ hasText: NAME })
  await expect(row).toContainText('your own source')
  await expect(row).toContainText('2 kg CO2e per kg')

  // Change the factor; the history says so
  const menu = row.getByRole('button', { name: `Actions for ${NAME}` })
  await menu.click()
  await page.getByRole('menuitem', { name: 'Factors...' }).click()
  await expect(dialog.getByText(`Up to ${THIS_YEAR - 1}`)).toBeVisible() // the earlier year covers the years before too
  await dialog.getByRole('button', { name: new RegExp(`^Change the ${THIS_YEAR} factor`) }).click()
  await dialog.getByLabel('Factor', { exact: true }).fill('3.5')
  await dialog.getByRole('button', { name: 'Save factor' }).click()
  await expect(dialog.getByText(/changed the \d{4} factor: 2 to 3.5 kg CO2e per kg/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toContainText('3.5 kg CO2e per kg')

  // Use it for an entry
  await page.goto('/emissions/new')
  await page.locator('label', { hasText: 'Scope 1' }).click()
  await page.locator('#category').click()
  await page.getByRole('option', { name: 'Process gases' }).click()
  await page.locator('#sourceId').click()
  await page.getByRole('option').filter({ hasText: NAME }).click()
  await page.locator('#amount').fill('100')
  await page.locator('#period').fill(month())
  await expect(page.getByText(/= 350 kg CO2e/)).toBeVisible()
  await expect(page.getByText(/^Own \d{4} factor$/)).toBeVisible()
  await page.getByRole('button', { name: 'Add entry' }).click()
  await toast(page, 'Entry added').getByRole('button', { name: 'View entries' }).click()
  await page.waitForURL('**/emissions**')
  const entry = page.locator('main tbody tr').filter({ hasText: NAME })
  await entry.getByRole('button', { name: `Actions for ${NAME}` }).click()
  await page.getByRole('menuitem', { name: 'View details' }).click()
  await expect(dialog.getByText(/^3.5 kg CO2e per kg \(Own \d{4}/)).toBeVisible()
  await expect(dialog.getByText('Supplier certificate A')).toBeVisible()
  await page.keyboard.press('Escape')

  // An own factor for a built-in source: an unusual value gets a warning, not a
  // refusal. Removing it brings the built-in factor back.
  await page.goto('/settings/sources')
  const water = page.locator('main li').filter({ hasText: 'Water supply' }).first()
  await water.getByRole('button', { name: /^Actions for / }).click()
  await page.getByRole('menuitem', { name: 'Factors, or set your own...' }).click()
  await dialog.getByRole('button', { name: 'Set your own' }).click()
  await dialog.getByLabel('Factor', { exact: true }).fill('50')
  await expect(dialog.getByText(/more than 10 times different/)).toBeVisible()
  await dialog.getByLabel('Reference').fill('Water company report')
  await dialog.getByRole('button', { name: 'Save factor' }).click()
  await expect(dialog.getByText('Water company report', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: /^Remove the \d{4} factor/ }).click()
  await expect(dialog.getByText('None. The built-in factors are used.')).toBeVisible()
  await page.keyboard.press('Escape')

  // Archive it (it has an entry, so it can't be deleted) and restore it
  await menu.click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  const archived = page.getByRole('region', { name: 'Archived' }).locator('li').filter({ hasText: NAME })
  await expect(archived).toBeVisible()
  await expect(archived.getByRole('button', { name: `Delete ${NAME}` })).toBeHidden()
  await archived.getByRole('button', { name: `Restore ${NAME}` }).click()
  await expect(toast(page, `Restored ${NAME}`)).toBeVisible()
  await expect(archived).toBeHidden()
  await expect(row).toContainText('3.5 kg CO2e per kg')
})
