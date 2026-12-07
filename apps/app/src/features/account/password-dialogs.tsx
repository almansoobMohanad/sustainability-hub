import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { Button } from '@hub/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hub/ui/components/dialog'
import { Label } from '@hub/ui/components/label'
import { toast } from '@hub/ui/components/sonner'
import { FieldError, FormMessage } from '@/features/auth/auth-parts'
import { NETWORK_ERROR_MESSAGE, PASSWORD_HINT, authErrorMessage, isPasswordError } from '@/features/auth/auth-errors'
import { PasswordInput } from '@/features/auth/password-input'
import { forgetSession } from '@/features/auth/session'
import { authClient } from '@/lib/auth-client'
import { accountQueryOptions } from './queries'

const changeSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: z.string().min(12, 'Use at least 12 characters').max(128, 'Use at most 128 characters'),
  })
  .refine((values) => values.newPassword !== values.currentPassword, {
    path: ['newPassword'],
    message: 'Choose a password different from your current one',
  })
type ChangeValues = z.infer<typeof changeSchema>

/*
  Current + new password. Every other device is signed out (a changed password
  often means "someone else may know the old one"); this one stays signed in
  with a new session, in the same company. The API emails the owner.
*/
export function ChangePasswordDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [formError, setFormError] = useState<string | null>(null)
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ChangeValues>({ resolver: zodResolver(changeSchema), defaultValues: { currentPassword: '', newPassword: '' } })

  async function onSubmit(values: ChangeValues) {
    setFormError(null)
    try {
      const { error } = await authClient.changePassword({ ...values, revokeOtherSessions: true })
      if (error) {
        if (error.code === 'INVALID_PASSWORD') {
          setError('currentPassword', { message: "That isn't your current password." }, { shouldFocus: true })
        } else if (isPasswordError(error)) {
          setError('newPassword', { message: authErrorMessage(error) }, { shouldFocus: true })
        } else {
          setFormError(authErrorMessage(error))
        }
        return
      }
      // This device now has a new session (cookie); the others are gone
      forgetSession(queryClient)
      await queryClient.invalidateQueries({ queryKey: accountQueryOptions.queryKey })
      toast.success('Password changed', { description: 'Your other devices were signed out.' })
      onClose()
    } catch {
      setFormError(NETWORK_ERROR_MESSAGE)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit(onSubmit)} noValidate className="grid min-w-0 grid-cols-1 gap-5">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>Your other devices will be signed out. You stay signed in here.</DialogDescription>
          </DialogHeader>

          {formError ? <FormMessage tone="error">{formError}</FormMessage> : null}

          {/* For password managers: which account the new password belongs to */}
          <input type="email" autoComplete="username" value={email} readOnly hidden />
          <div className="space-y-2">
            <Label htmlFor="current-password">Current password</Label>
            <PasswordInput
              id="current-password"
              autoComplete="current-password"
              className="h-10"
              aria-invalid={Boolean(errors.currentPassword)}
              aria-describedby={errors.currentPassword ? 'current-password-error' : undefined}
              {...register('currentPassword')}
            />
            <FieldError id="current-password-error" message={errors.currentPassword?.message} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="new-password">New password</Label>
            <PasswordInput
              id="new-password"
              autoComplete="new-password"
              className="h-10"
              aria-invalid={Boolean(errors.newPassword)}
              aria-describedby={errors.newPassword ? 'new-password-error new-password-hint' : 'new-password-hint'}
              {...register('newPassword')}
            />
            <FieldError id="new-password-error" message={errors.newPassword?.message} />
            <p id="new-password-hint" className="text-xs text-muted-foreground">
              {PASSWORD_HINT}
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" className="rounded-full" disabled={isSubmitting} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="rounded-full" disabled={isSubmitting}>
              {isSubmitting ? 'Changing...' : 'Change password'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/*
  For people who only sign in with Google: a link to their own email, the same
  as "Forgot password" (Better Auth adds the password when the link is used).
  Using it signs them out everywhere, like every reset.
*/
export function SetPasswordDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function send() {
    setSending(true)
    setFailure(null)
    try {
      const { error } = await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' })
      if (error) {
        setFailure(authErrorMessage(error))
        return
      }
      toast.success(`Link sent to ${email}`, { description: 'It works once, within 1 hour.' })
      onClose()
    } catch {
      setFailure(NETWORK_ERROR_MESSAGE)
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Set a password</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            We'll email a link to {email}. Open it to choose your password. Saving it signs you out on every device, this one
            too; then sign in with Google or your new password.
          </DialogDescription>
        </DialogHeader>
        {failure ? <FormMessage tone="error">{failure}</FormMessage> : null}
        <DialogFooter>
          <Button type="button" variant="outline" className="rounded-full" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" className="rounded-full" disabled={sending} onClick={() => void send()}>
            {sending ? 'Sending...' : 'Email me the link'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
