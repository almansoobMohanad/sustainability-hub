import { describe, expect, test } from 'vitest'
import { and, eq, sql } from '@hub/db'
import { accounts, sessions } from '@hub/db/schema'
import { PASSWORD, Person, createCompany, createTestApi, linkIn, signUp, uniqueEmail } from './support/test-api'

/*
  The Account page: name, password (change, or set one by email for people who
  only use Google) and the devices someone is signed in on.
*/

const api = createTestApi()
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0'
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1'
const NEW_PASSWORD = 'a-brand-new-password-42'

/** The same person signing in from another browser */
async function anotherDevice(person: Person, userAgent?: string, password = PASSWORD) {
  const device = new Person(api, person.email, person.name)
  device.userAgent = userAgent
  const signedIn = await device.post('/auth/sign-in/email', { email: person.email, password })
  expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200)
  device.id = person.id
  return device
}

describe('GET /v1/account', () => {
  test('how you sign in, and your devices (this one first, never their tokens)', async () => {
    const person = await signUp(api)
    await anotherDevice(person, EDGE)
    const phone = await anotherDevice(person, IPHONE)

    const { status, body, headers } = await phone.get('/v1/account')
    expect(status).toBe(200)
    expect(headers.get('cache-control')).toBe('no-store')
    expect(body.signIn).toEqual({ password: true, google: false })
    expect(body.sessions).toHaveLength(3)
    expect(body.sessions[0]).toMatchObject({ current: true, browser: 'Safari', os: 'iOS', mobile: true })
    expect(body.sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1)
    expect(body.sessions.find((s: { browser: string }) => s.browser === 'Edge')).toMatchObject({ os: 'Windows', mobile: false })

    const tokens = await api.db.select({ token: sessions.token }).from(sessions).where(eq(sessions.userId, person.id))
    const text = JSON.stringify(body)
    for (const { token } of tokens) expect(text).not.toContain(token)
  })

  test('ended sessions are not listed', async () => {
    const person = await signUp(api)
    const laptop = await anotherDevice(person, EDGE)
    const laptopId = (await person.get('/v1/account')).body.sessions.find((s: { current: boolean }) => !s.current).id
    await api.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, laptopId))
    const { body } = await person.get('/v1/account')
    expect(body.sessions.map((s: { id: string }) => s.id)).not.toContain(laptopId)
    expect((await laptop.get('/v1/me')).status).toBe(401)
  })

  test('signed out: 401', async () => {
    expect((await new Person(api, uniqueEmail(), '').get('/v1/account')).status).toBe(401)
  })
})

describe('signing devices out', () => {
  test('one other device: it is signed out, this one and the rest stay', async () => {
    const person = await signUp(api)
    const laptop = await anotherDevice(person, EDGE)
    const phone = await anotherDevice(person, IPHONE)
    const { body } = await person.get('/v1/account')
    const laptopSession = body.sessions.find((s: { browser: string | null }) => s.browser === 'Edge')

    expect((await person.delete(`/v1/account/sessions/${laptopSession.id}`)).status).toBe(204)
    expect((await laptop.get('/v1/me')).status).toBe(401)
    expect((await phone.get('/v1/me')).status).toBe(200)
    expect((await person.get('/v1/me')).status).toBe(200)
    // Already gone
    expect((await person.delete(`/v1/account/sessions/${laptopSession.id}`)).status).toBe(404)
  })

  test("not this device (that's Sign out), and never someone else's", async () => {
    const person = await signUp(api)
    const stranger = await signUp(api)
    const own = (await person.get('/v1/account')).body.sessions[0]
    expect((await person.delete(`/v1/account/sessions/${own.id}`)).status).toBe(400)

    const theirs = (await stranger.get('/v1/account')).body.sessions[0]
    expect((await person.delete(`/v1/account/sessions/${theirs.id}`)).status).toBe(404)
    expect((await stranger.get('/v1/me')).status).toBe(200)
    expect((await person.delete('/v1/account/sessions/not-a-uuid')).status).toBe(400)
  })

  test('every other device at once', async () => {
    const person = await signUp(api)
    const laptop = await anotherDevice(person, EDGE)
    const phone = await anotherDevice(person, IPHONE)
    const stranger = await signUp(api)

    const { status, body } = await phone.post('/v1/account/sessions/sign-out-others')
    expect(status).toBe(200)
    expect(body).toEqual({ signedOut: 2 })
    expect((await phone.get('/v1/me')).status).toBe(200)
    expect((await laptop.get('/v1/me')).status).toBe(401)
    expect((await person.get('/v1/me')).status).toBe(401)
    expect((await stranger.get('/v1/me')).status).toBe(200)
    expect((await phone.get('/v1/account')).body.sessions).toHaveLength(1)
  })
})

describe('name', () => {
  test('changed and stored trimmed', async () => {
    const person = await signUp(api)
    const changed = await person.post('/auth/update-user', { name: '  Aisyah   Rahman ' })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect((await person.get('/v1/me')).body.user.name).toBe('Aisyah Rahman')
  })

  test('refused: empty, too long, on two lines', async () => {
    const person = await signUp(api, 'Kept Name')
    for (const name of ['   ', 'a'.repeat(101), 'Aisyah\nRahman', 42]) {
      const response = await person.post('/auth/update-user', { name })
      expect(response.status, String(name)).toBe(400)
      expect(response.body.code).toBe('INVALID_NAME')
    }
    expect((await person.get('/v1/me')).body.user.name).toBe('Kept Name')
  })

  test('only the name: no photo address, email or other fields', async () => {
    const person = await signUp(api, 'Kept Name')
    for (const body of [{ image: 'https://evil.example/x.png' }, { name: 'New', emailVerified: false }, { email: uniqueEmail() }]) {
      const response = await person.post('/auth/update-user', body)
      expect(response.status, JSON.stringify(body)).toBe(400)
    }
    const me = (await person.get('/v1/me')).body.user
    expect(me).toMatchObject({ name: 'Kept Name', email: person.email, image: null })
  })

  test('the same rule at sign-up', async () => {
    const email = uniqueEmail()
    const person = new Person(api, email, '')
    const refused = await person.post('/auth/sign-up/email', { name: 'Two\nLines', email, password: PASSWORD })
    expect(refused.status).toBe(400)
    const photo = await person.post('/auth/sign-up/email', { name: 'Photo', email, password: PASSWORD, image: 'https://evil.example/x.png' })
    expect(photo.status).toBe(400)
    const created = await person.post('/auth/sign-up/email', { name: ' Spaced  Name ', email, password: PASSWORD })
    expect(created.status).toBe(200)
    const [row] = await api.db.execute<{ name: string }>(sql`select name from users where email = ${email}`).then((r) => r.rows)
    expect(row?.name).toBe('Spaced Name')
  })
})

describe('changing the password', () => {
  test('needs the current password and follows the password rules', async () => {
    const person = await signUp(api)
    const wrong = await person.post('/auth/change-password', { currentPassword: 'not-my-password-1', newPassword: NEW_PASSWORD, revokeOtherSessions: true })
    expect(wrong.status).toBe(400)
    expect(wrong.body.code).toBe('INVALID_PASSWORD')
    const short = await person.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short', revokeOtherSessions: true })
    expect(short.status).toBe(400)
    expect(short.body.code).toBe('PASSWORD_TOO_SHORT')
    // Nothing changed, and no email about it
    expect(api.emails.some((e) => e.to === person.email && /password (was )?changed/i.test(e.subject))).toBe(false)
    expect((await new Person(api, person.email, '').post('/auth/sign-in/email', { email: person.email, password: PASSWORD })).status).toBe(200)
  })

  test('signs the other devices out, keeps this one in its company, and emails the owner', async () => {
    const person = await signUp(api)
    await createCompany(api, { admin: person, template: false })
    const second = await createCompany(api, { admin: person, template: false })
    // The second (newer) company is active; a new sign-in would start in the first
    expect((await person.get('/v1/me')).body.activeCompanyId).toBe(second.id)
    const laptop = await anotherDevice(person, EDGE)

    const changed = await person.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeOtherSessions: true })
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)

    expect((await laptop.get('/v1/me')).status).toBe(401)
    const me = await person.get('/v1/me')
    expect(me.status).toBe(200)
    expect(me.body.activeCompanyId).toBe(second.id)
    expect((await person.get('/v1/account')).body.sessions).toHaveLength(1)

    const email = await api.emailTo(person.email, /password (was )?changed/i)
    expect(email.text).toContain('your other devices were signed out')

    const fresh = new Person(api, person.email, '')
    expect((await fresh.post('/auth/sign-in/email', { email: person.email, password: PASSWORD })).status).toBe(401)
    expect((await fresh.post('/auth/sign-in/email', { email: person.email, password: NEW_PASSWORD })).status).toBe(200)
  })

  test('limited to 10 tries in 15 minutes (Better Auth alone would allow 3 every 10 seconds)', async () => {
    const person = await signUp(api)
    const statuses: number[] = []
    for (let attempt = 0; attempt < 11; attempt++) {
      statuses.push((await person.post('/auth/change-password', { currentPassword: `wrong-password-${attempt}`, newPassword: NEW_PASSWORD })).status)
    }
    expect(statuses).toEqual([...Array(10).fill(400), 429])
  })
})

describe('people who only sign in with Google', () => {
  /** A signed-in person whose only sign-in is Google (as if they had signed up with it) */
  async function googleOnly() {
    const person = await signUp(api)
    await api.db.delete(accounts).where(and(eq(accounts.userId, person.id), eq(accounts.providerId, 'credential')))
    await api.db.insert(accounts).values({ userId: person.id, providerId: 'google', accountId: `google-${person.id}` })
    return person
  }

  test("have no password to change; they set one with the emailed link", async () => {
    const person = await googleOnly()
    expect((await person.get('/v1/account')).body.signIn).toEqual({ password: false, google: true })
    const change = await person.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
    expect(change.status).toBe(400)

    // What the Account page's "Set a password" does: a reset link to their own email
    expect((await person.post('/auth/request-password-reset', { email: person.email, redirectTo: '/reset-password' })).status).toBe(200)
    const token = new URL(linkIn(await api.emailTo(person.email, /reset/i))).pathname.split('/').at(-1)!
    expect((await new Person(api, person.email, '').post('/auth/reset-password', { token, newPassword: NEW_PASSWORD })).status).toBe(200)

    // Signed out everywhere (like every reset); now both ways work
    expect((await person.get('/v1/me')).status).toBe(401)
    const fresh = new Person(api, person.email, '')
    expect((await fresh.post('/auth/sign-in/email', { email: person.email, password: NEW_PASSWORD })).status).toBe(200)
    expect((await fresh.get('/v1/account')).body.signIn).toEqual({ password: true, google: true })
  })
})
