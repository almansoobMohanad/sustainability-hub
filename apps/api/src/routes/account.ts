import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, gt, ne, sql, type Database } from '@hub/db'
import { accounts, sessions } from '@hub/db/schema'
import { deviceFromUserAgent } from '@hub/shared/account'
import type { Auth } from '../auth/auth'
import { requireSession, type AuthVariables } from '../auth/require-session'
import { createRouter, errorResponse } from './common'

/*
  The signed-in person's own account (the app's Account page):
    GET  /v1/account                          how they sign in + where they're signed in
    DELETE /v1/account/sessions/{id}          signs one other device out
    POST /v1/account/sessions/sign-out-others signs every other device out

  Changing the name or password goes through Better Auth (/api/auth/update-user,
  /api/auth/change-password; rules in auth/auth.ts). Sessions are listed by
  their id, never their token: a token is a sign-in, so it never leaves the
  httpOnly cookie (Better Auth's own /list-sessions returns tokens to the page).
  Deleting a session row signs that device out at its next request: the API
  looks every session up in the database (no cookie cache).
*/

/** The most devices listed (newest first); more is unusual and they expire after 7 days anyway */
const MAX_SESSIONS = 50

const SessionSchema = z
  .object({
    id: z.uuid(),
    /** The device this request came from */
    current: z.boolean(),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    mobile: z.boolean(),
    signedInAt: z.string(),
  })
  .openapi('AccountSession')

const AccountSchema = z
  .object({
    signIn: z.object({
      /** Has a password (people who signed up with Google may not) */
      password: z.boolean(),
      google: z.boolean(),
    }),
    sessions: z.array(SessionSchema),
  })
  .openapi('Account')

const getRoute = createRoute({
  method: 'get',
  path: '/v1/account',
  tags: ['Account'],
  summary: 'How you sign in, and the devices you are signed in on',
  responses: {
    200: { description: 'Your account', content: { 'application/json': { schema: AccountSchema } } },
    401: errorResponse('Not signed in'),
  },
})

const signOutRoute = createRoute({
  method: 'delete',
  path: '/v1/account/sessions/{id}',
  tags: ['Account'],
  summary: 'Sign out one of your other devices',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: 'Signed out' },
    400: errorResponse('This device (use Sign out)'),
    401: errorResponse('Not signed in'),
    404: errorResponse('No such session of yours'),
  },
})

const signOutOthersRoute = createRoute({
  method: 'post',
  path: '/v1/account/sessions/sign-out-others',
  tags: ['Account'],
  summary: 'Sign out every device except this one',
  responses: {
    200: {
      description: 'Signed out',
      content: { 'application/json': { schema: z.object({ signedOut: z.number().int() }) } },
    },
    401: errorResponse('Not signed in'),
  },
})

export function accountRoutes({ db, auth }: { db: Database; auth: Auth }) {
  const app = createRouter<{ Variables: AuthVariables }>()
  app.use('/v1/account', requireSession(auth))
  app.use('/v1/account/*', requireSession(auth))

  app.openapi(getRoute, async (c) => {
    const userId = c.var.user.id
    const [methods, rows] = await Promise.all([
      db
        .select({ provider: accounts.providerId, hasPassword: sql<boolean>`${accounts.password} is not null` })
        .from(accounts)
        .where(eq(accounts.userId, userId)),
      db
        .select({ id: sessions.id, userAgent: sessions.userAgent, createdAt: sessions.createdAt })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, sql`now()`)))
        .orderBy(desc(sessions.createdAt))
        .limit(MAX_SESSIONS),
    ])
    const currentId = c.var.session.id
    return c.json(
      {
        signIn: {
          password: methods.some((method) => method.provider === 'credential' && method.hasPassword),
          google: methods.some((method) => method.provider === 'google'),
        },
        sessions: rows
          .map((row) => ({
            id: row.id,
            current: row.id === currentId,
            ...deviceFromUserAgent(row.userAgent),
            signedInAt: row.createdAt.toISOString(),
          }))
          // This device first
          .sort((a, b) => Number(b.current) - Number(a.current)),
      },
      200,
    )
  })

  app.openapi(signOutRoute, async (c) => {
    const { id } = c.req.valid('param')
    if (id === c.var.session.id) {
      return c.json({ error: { code: 'current_session', message: 'This is the device you are using: use Sign out instead.' } }, 400)
    }
    // Only the person's own sessions: someone else's id simply isn't found
    const deleted = await db
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.userId, c.var.user.id)))
      .returning({ id: sessions.id })
    if (deleted.length === 0) {
      return c.json({ error: { code: 'not_found', message: 'That device is already signed out.' } }, 404)
    }
    return c.body(null, 204)
  })

  app.openapi(signOutOthersRoute, async (c) => {
    const deleted = await db
      .delete(sessions)
      .where(and(eq(sessions.userId, c.var.user.id), ne(sessions.id, c.var.session.id)))
      .returning({ id: sessions.id })
    return c.json({ signedOut: deleted.length }, 200)
  })

  return app
}
