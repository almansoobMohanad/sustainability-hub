import { expect, test, toast } from '../support/fixtures'
import { month } from '../support/settings'

/*
  Reduction targets: with a verified entry of last year (a complete year, so
  it can be the base year), set a target from the 1.5 °C preset, find it on
  the Targets page and the dashboard, open it (no trend yet, chart and table),
  see it in its history, and archive it again.
*/
const THIS_YEAR = Number(month().slice(0, 4))
const LAST_YEAR = THIS_YEAR - 1

test('set a target from verified data, see where it stands, archive it', async ({ page }) => {
  // The base year's data, sent the way the app sends it (the form only takes one month at a time)
  const { sources } = (await (await page.request.get(`/api/v1/company/sources?year=${LAST_YEAR}`)).json()) as {
    sources: { id: string; scope: number }[]
  }
  const electricity = sources.find((source) => source.scope === 2)!
  const added = await page.request.post('/api/v1/emissions/entries', {
    data: { sourceId: electricity.id, unit: 'kWh', amount: 5_000, period: `${LAST_YEAR}-06` },
  })
  expect(added.status()).toBe(201)
  const entry = (await added.json()) as { id: string; status: string }
  if (entry.status === 'pending') expect((await page.request.post(`/api/v1/emissions/entries/${entry.id}/verify`)).status()).toBe(200)

  await page.goto('/')
  await page.getByRole('link', { name: 'Targets', exact: true }).click()
  await page.waitForURL('**/reduction/targets')
  await page.getByRole('button', { name: 'New target' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Set a reduction target' })).toBeVisible()
  // The 1.5 °C pace is the first starting point: Scope 1 and 2, 4.2% a year, last year as the base
  await expect(dialog.getByRole('combobox', { name: 'Base year' })).toContainText(String(LAST_YEAR))
  await expect(dialog.getByRole('button', { name: 'Scope 3' })).toHaveAttribute('aria-pressed', 'false')
  await expect(dialog.getByText(/of \d{4} less each year/)).toBeVisible()
  // A stray click outside keeps the form
  await page.mouse.click(5, 5)
  await dialog.getByRole('button', { name: 'Set target' }).click()
  await expect(toast(page, /^Set the target/)).toBeVisible()

  const row = page.locator('main li').filter({ hasText: 'Scope 1 and 2' })
  await expect(row).toContainText('No full year yet')
  await expect(row).toContainText(`less by ${THIS_YEAR + 5} than ${LAST_YEAR}`)

  // The dashboard shows it too
  await page.goto('/')
  await expect(page.getByText('Reduction targets')).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: /Scope 1 and 2/ }).click()

  // Its own page: figures, the chart or a table, the history
  await expect(page.getByRole('heading', { level: 2, name: /Scope 1 and 2/ })).toBeVisible()
  await expect(page.getByRole('term').filter({ hasText: `Base year ${LAST_YEAR}` })).toBeVisible()
  await expect(page.getByRole('group', { name: /verified emissions per year against the target path/ })).toBeVisible()
  // One complete year: no trend yet, and it says what it needs
  await expect(page.getByRole('region', { name: 'Trend' })).toContainText('A trend shows once there are 3 complete years')
  // (the plan has its own Chart/Table switch once initiatives count toward the target)
  await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Table' }).click()
  await expect(page.getByRole('row').filter({ hasText: `${LAST_YEAR}base` })).toBeVisible()
  await page.getByRole('button', { name: 'History' }).click()
  await expect(page.getByRole('dialog').getByText(/E2E Tester set/)).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  await expect(toast(page, /^Archived/)).toBeVisible()
  await expect(page.getByText(/^Archived by E2E Tester/)).toBeVisible()
})
