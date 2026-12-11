import { expect, test, toast } from '../support/fixtures'
import { month } from '../support/settings'

/*
  Reduction initiatives: with a Scope 2 target set from last year's verified
  data, add an initiative (assigned to me, on an electricity source), see it
  count toward the target, update its progress with a note, find it with
  "Assigned to me", see it in the target's plan with a growth figure, and
  cancel it again (cancelled initiatives no longer count).
*/
const THIS_YEAR = Number(month().slice(0, 4))
const LAST_YEAR = THIS_YEAR - 1

test('add an initiative, update its progress, see it in the target plan', async ({ page }) => {
  // A target to count toward, set the way the app sets it
  const { sources } = (await (await page.request.get(`/api/v1/company/sources?year=${LAST_YEAR}`)).json()) as {
    sources: { id: string; scope: number; name: string }[]
  }
  const electricity = sources.find((source) => source.scope === 2)!
  const added = await page.request.post('/api/v1/emissions/entries', {
    data: { sourceId: electricity.id, unit: 'kWh', amount: 8_000, period: `${LAST_YEAR}-03` },
  })
  expect(added.status()).toBe(201)
  const entry = (await added.json()) as { id: string; status: string }
  if (entry.status === 'pending') expect((await page.request.post(`/api/v1/emissions/entries/${entry.id}/verify`)).status()).toBe(200)
  const name = `Scope 2 plan ${Date.now()}`
  const created = await page.request.post('/api/v1/targets', {
    data: {
      name,
      scopes: [2],
      kind: 'absolute',
      metricId: null,
      baseYear: LAST_YEAR,
      targetYear: THIS_YEAR + 4,
      reductionPercent: 40,
      preset: 'custom',
      milestones: [],
      notes: null,
    },
  })
  expect(created.status()).toBe(201)
  const target = (await created.json()) as { id: string }

  await page.goto('/')
  await page.getByRole('link', { name: 'Initiatives', exact: true }).click()
  await page.waitForURL('**/reduction/initiatives')
  await page.getByRole('button', { name: 'New initiative' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'New initiative' })).toBeVisible()
  const title = `Solar panels ${Date.now()}`
  await dialog.getByLabel('Name', { exact: true }).fill(title)
  await dialog.getByRole('button', { name: 'Scope 2' }).click()
  await dialog.getByLabel('Expected saving', { exact: true }).fill('1.5')
  await dialog.getByLabel('Saves from', { exact: true }).fill(String(THIS_YEAR + 1))
  await dialog.getByRole('group', { name: 'Sources' }).getByText(electricity.name, { exact: true }).click()
  await dialog.getByRole('group', { name: 'Assigned to' }).getByText(/\(you\)/).click()
  // A stray click outside keeps the form
  await page.mouse.click(5, 5)
  await dialog.getByRole('button', { name: 'Add initiative' }).click()
  await expect(toast(page, /^Added/)).toBeVisible()

  // Its own page: the target it counts toward, then a progress update with a note
  await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Counts toward' })).toContainText(name)
  await page.getByRole('button', { name: 'Update progress' }).click()
  const progress = page.getByRole('dialog')
  await progress.getByText('In progress', { exact: true }).click()
  await progress.getByLabel('Progress', { exact: true }).fill('40')
  await progress.getByLabel('Note (optional)', { exact: true }).fill('Quotes from three installers')
  await progress.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Progress updated')).toBeVisible()
  const log = page.getByRole('region', { name: 'Progress log' })
  await expect(log).toContainText('Quotes from three installers')
  await expect(log).toContainText('Progress: 0% → 40%')

  // "Assigned to me" finds it, in progress
  await page.getByRole('link', { name: 'All initiatives' }).click()
  await page.getByRole('button', { name: 'Assigned to me' }).click()
  await page.getByRole('group', { name: 'Status' }).getByText('In progress').click()
  await expect(page.getByRole('radio', { name: /^In progress/ })).toBeChecked()
  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible()

  // The target's plan counts it; growth changes business as usual
  await page.goto(`/reduction/targets/${target.id}`)
  const plan = page.getByRole('region', { name: `Your plan for ${THIS_YEAR + 4}` })
  await expect(plan).toContainText(title)
  await expect(plan.getByRole('group', { name: /Your plan for \d{4} in t CO2e/ })).toBeVisible()
  await plan.getByLabel('Business-as-usual growth', { exact: true }).fill('2')
  await plan.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Growth set to 2% a year')).toBeVisible()
  await plan.getByRole('group', { name: 'Plan view' }).getByRole('button', { name: 'Table' }).click()
  await expect(plan.getByRole('row').filter({ hasText: 'Growth' })).toBeVisible()

  // Cancelled: it stops counting
  await plan.getByRole('link', { name: new RegExp(title) }).click()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menuitem', { name: 'Cancel initiative' }).click()
  await expect(toast(page, /^Cancelled/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Counts toward' })).toContainText("Nothing while it's cancelled")
  expect((await page.request.post(`/api/v1/targets/${target.id}/archive`)).status()).toBe(200)
})
