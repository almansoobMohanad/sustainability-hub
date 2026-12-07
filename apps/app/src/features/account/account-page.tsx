import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Monitor, Smartphone } from 'lucide-react'
import { z } from 'zod'
import { Button } from '@hub/ui/components/button'
import { Input } from '@hub/ui/components/input'
import { Skeleton } from '@hub/ui/components/skeleton'
import { toast } from '@hub/ui/components/sonner'
import { NAME_LIMITS, deviceName } from '@hub/shared/account'
import { PageHeader } from '@/components/page-header'
import { PageBody, PageSection, PageTitle } from '@/components/page-layout'
import { NETWORK_ERROR_MESSAGE, authErrorMessage } from '@/features/auth/auth-errors'
import { useMe } from '@/features/company/me'
import { errorMessage } from '@/lib/api'
import { authClient } from '@/lib/auth-client'
import { ChangePasswordDialog, SetPasswordDialog } from './password-dialogs'
import { accountQueryOptions, useSignOutDevice, useSignOutOtherDevices, type AccountSession } from './queries'

/*
  The person's own account (manager's feedback 2026-12-07: "No profile page?
  To change password?"): name, email, password and the devices they're signed
  in on. The same in every company they belong to. One flat section each, like
  Company settings; outcomes are toasts.
  Email changes and deleting the account come later.
*/
export function AccountPage() {
  const me = useMe()

  return (
    <>
      <PageHeader title="Account" />
      <PageBody className="max-w-5xl gap-2">
        <PageTitle title="Account" info="Your own sign-in details. They're the same in every company you belong to." />

        <div className="divide-y">
          <PageSection
            id="account-name"
            title="Name"
            info="Shown to the people in your companies, e.g. on Members, in the history of entries and reports, and in invitations you send."
          >
            <NameSetting name={me.user.name} />
          </PageSection>

          <PageSection id="account-email" title="Email" info="You sign in with this address, and the app's emails go to it. It can't be changed yet.">
            <p className="text-sm [overflow-wrap:anywhere]">{me.user.email}</p>
          </PageSection>

          <PageSection
            id="account-password"
            title="Password"
            info="At least 12 characters. A password that has appeared in a known data breach is refused."
          >
            <PasswordSetting email={me.user.email} />
          </PageSection>

          <PageSection
            id="account-devices"
            title="Devices"
            info="Where you're signed in. Signing a device out ends its session at once; it can sign in again with your password or Google. Sessions end by themselves after 7 days without use."
          >
            <Devices />
          </PageSection>
        </div>
      </PageBody>
    </>
  )
}

const nameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(NAME_LIMITS.min, 'Enter your name')
    .max(NAME_LIMITS.max, `Use at most ${NAME_LIMITS.max} characters`),
})
type NameValues = z.infer<typeof nameSchema>

function NameSetting({ name }: { name: string }) {
  const queryClient = useQueryClient()
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<NameValues>({ resolver: zodResolver(nameSchema), values: { name } })

  async function onSubmit(values: NameValues) {
    try {
      const { error } = await authClient.updateUser({ name: values.name })
      if (error) {
        toast.error(authErrorMessage(error))
        return
      }
      // The name appears in many places (sidebar, members, history): refresh what's on screen
      await queryClient.invalidateQueries()
      reset({ name: values.name.trim().replace(/\s+/g, ' ') })
      toast.success('Name saved')
    } catch {
      toast.error(NETWORK_ERROR_MESSAGE)
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="account-name-input"
          aria-label="Name"
          autoComplete="name"
          className="h-10 sm:max-w-sm"
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? 'account-name-error' : undefined}
          {...register('name')}
        />
        {isDirty ? (
          <Button type="submit" className="h-10 w-fit rounded-full px-5" disabled={isSubmitting}>
            {isSubmitting ? 'Saving...' : 'Save'}
          </Button>
        ) : null}
      </div>
      {errors.name ? (
        <p id="account-name-error" className="text-sm text-destructive">
          {errors.name.message}
        </p>
      ) : null}
    </form>
  )
}

/*
  With a password: change it (current + new). People who signed up with Google
  have none; Better Auth only lets them set one through the emailed reset link
  (its "set password" is server-only), so that's what "Set a password" sends.
*/
function PasswordSetting({ email }: { email: string }) {
  const account = useQuery(accountQueryOptions)
  const [dialog, setDialog] = useState<'change' | 'set' | null>(null)

  if (account.isPending) return <Skeleton className="h-10 w-full max-w-sm" />
  if (account.isError) return <p className="text-sm text-destructive">{errorMessage(account.error)}</p>

  const { password, google } = account.data.signIn
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        {password
          ? google
            ? 'You sign in with your password or with Google.'
            : 'You sign in with your email and password.'
          : 'You sign in with Google. Set a password to sign in with your email too.'}
      </p>
      <Button variant="outline" className="h-10 w-fit rounded-full px-5" onClick={() => setDialog(password ? 'change' : 'set')}>
        {password ? 'Change password' : 'Set a password'}
      </Button>
      {dialog === 'change' ? <ChangePasswordDialog email={email} onClose={() => setDialog(null)} /> : null}
      {dialog === 'set' ? <SetPasswordDialog email={email} onClose={() => setDialog(null)} /> : null}
    </div>
  )
}

/** "3 Dec 2026, 14:05" in the person's own time zone */
function signedInText(iso: string) {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Devices() {
  const account = useQuery(accountQueryOptions)
  const signOutOthers = useSignOutOtherDevices()

  if (account.isPending) return <Skeleton className="h-28 w-full" />
  if (account.isError) return <p className="text-sm text-destructive">{errorMessage(account.error)}</p>

  const { sessions } = account.data
  const others = sessions.filter((session) => !session.current).length

  async function signOutAll() {
    try {
      const { signedOut } = await signOutOthers.mutateAsync()
      toast.success(signedOut === 1 ? 'Signed out 1 other device' : `Signed out ${signedOut} other devices`)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="divide-y overflow-hidden rounded-xl border" aria-label="Devices you're signed in on">
        {sessions.map((session) => (
          <DeviceRow key={session.id} session={session} />
        ))}
      </ul>
      {others > 0 ? (
        <Button variant="outline" className="h-10 w-fit rounded-full px-5" disabled={signOutOthers.isPending} onClick={() => void signOutAll()}>
          {signOutOthers.isPending ? 'Signing out...' : 'Sign out of all other devices'}
        </Button>
      ) : null}
    </div>
  )
}

function DeviceRow({ session }: { session: AccountSession }) {
  const signOut = useSignOutDevice()
  const name = deviceName(session)
  const Icon = session.mobile ? Smartphone : Monitor

  async function signOutDevice() {
    try {
      await signOut.mutateAsync(session.id)
      toast.success(`Signed out ${name}`)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
          <span className="truncate">{name}</span>
          {session.current ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">This device</span>
          ) : null}
        </span>
        <span className="text-xs text-muted-foreground">Signed in {signedInText(session.signedInAt)}</span>
      </div>
      {session.current ? null : (
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 rounded-full"
          disabled={signOut.isPending}
          aria-label={`Sign out ${name}, signed in ${signedInText(session.signedInAt)}`}
          onClick={() => void signOutDevice()}
        >
          {signOut.isPending ? 'Signing out...' : 'Sign out'}
        </Button>
      )}
    </li>
  )
}
