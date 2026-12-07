import { expect, test } from '../support/fixtures'
import { linkInEmail } from '../support/mailpit'
import { newAccount } from '../support/settings'

/*
  The Account page with a person of its own: changing the password signs out
  every other device, which would end the session the other tests share.
  Rename, change the password (a wrong current one first), then sign out and
  in again with the new password.
*/
test.use({ storageState: { cookies: [], origins: [] } })

test('rename, change the password and sign in with the new one', async ({ page, problems }) => {
  const account = newAccount()
  const newPassword = `${account.password} changed`

  await page.goto('/sign-up')
  await page.getByLabel('Full name').fill(account.name)
  await page.getByLabel('Work email').fill(account.email)
  await page.getByLabel('Password', { exact: true }).fill(account.password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForURL('**/check-email**')
  await page.goto(await linkInEmail(account.email, 'Verify your email'))
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.waitForURL('**/create-company')
  await page.getByLabel('Company name').fill(account.company)
  await page.getByLabel('Sector').click()
  await page.getByRole('option', { name: 'Office and professional services' }).click()
  await page.getByLabel('Electricity grid').click()
  await page.getByRole('option', { name: 'Peninsular Malaysia' }).click()
  await page.getByRole('button', { name: 'Create company' }).click()
  await page.waitForURL((url) => url.pathname === '/')

  const userMenu = page.locator('[data-sidebar="footer"] button').last()
  await userMenu.click()
  await page.getByRole('menuitem', { name: 'Account' }).click()
  await page.waitForURL('**/account')

  // Name: Save appears once it changed; the sidebar shows the new name
  await page.getByRole('textbox', { name: 'Name' }).fill('E2E Renamed')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Name saved')).toBeVisible()
  await expect(userMenu).toContainText('E2E Renamed')

  await expect(page.getByText('This device')).toBeVisible()

  // Password: a wrong current password is refused at its field
  await page.getByRole('button', { name: 'Change password' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change password' })
  await dialog.getByLabel('Current password').fill(`${account.password} wrong`)
  await dialog.getByLabel('New password').fill(newPassword)
  await dialog.getByRole('button', { name: 'Change password' }).click()
  await expect(dialog.getByText("That isn't your current password.")).toBeVisible()
  // The browser logs that refusal (HTTP 400) as an error: expected here, and only once
  const refused = problems.filter((problem) => /status of 400/.test(problem))
  expect(refused).toHaveLength(1)
  problems.splice(problems.indexOf(refused[0]!), 1)
  await dialog.getByLabel('Current password').fill(account.password)
  await dialog.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('Password changed')).toBeVisible()
  await expect(dialog).toBeHidden()
  await linkInEmail(account.email, 'password was changed')

  // Still signed in here; then out, and in with the new password
  await page.reload()
  await expect(page.getByText('This device')).toBeVisible()
  await userMenu.click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.waitForURL('**/sign-in**')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Email' }).fill(account.email)
  await page.getByLabel('Password', { exact: true }).fill(newPassword)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await expect(userMenu).toContainText('E2E Renamed')
})
