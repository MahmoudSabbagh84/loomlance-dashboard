import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/Label'
import { FieldError } from '@/components/ui/FieldError'
import { Card } from '@/components/ui/Card'
import { SaveStatus } from '@/components/ui/SaveStatus'
import { useProfile, useUpdateProfile } from '@/hooks/useProfile'
import { useAutosaveForm } from '@/hooks/useAutosave'
import { useUser } from '@/hooks/useAuth'
import { updatePassword } from '@/api/auth'
import { newPasswordSchema } from '@/lib/password'
import { PasswordRequirements } from '@/features/auth/PasswordRequirements'

const profileSchema = z.object({
  display_name: z.string().min(1, 'Required').max(120),
})

const passwordSchema = z
  .object({
    current_password: z.string().min(1, 'Enter your current password.'),
    new_password: newPasswordSchema,
    confirm: z.string(),
  })
  .refine((d) => d.new_password === d.confirm, { message: 'Passwords don’t match.', path: ['confirm'] })

// Supabase errors that belong to one field are shown under it instead of in a toast.
const PASSWORD_ERROR_FIELD = {
  CURRENT_PASSWORD_WRONG: 'current_password',
  CURRENT_PASSWORD_REQUIRED: 'current_password',
  PASSWORD_WEAK: 'new_password',
  PASSWORD_BREACHED: 'new_password',
  SAME_PASSWORD: 'new_password',
}

export function AccountTab() {
  const { data: profile } = useProfile()
  const { user } = useUser()
  const update = useUpdateProfile()
  const [pwSubmitting, setPwSubmitting] = useState(false)

  const profileForm = useForm({
    resolver: zodResolver(profileSchema),
    values: { display_name: profile?.display_name ?? '' },
    resetOptions: { keepDirtyValues: true },
  })
  const pwForm = useForm({
    resolver: zodResolver(passwordSchema),
    defaultValues: { current_password: '', new_password: '', confirm: '' },
  })
  const pwErrors = pwForm.formState.errors

  const profileSave = useAutosaveForm({
    watch: profileForm.watch,
    commit: async () => {
      if (!(await profileForm.trigger())) return false
      await update.mutateAsync(profileForm.getValues())
    },
  })

  const onPassword = async ({ current_password, new_password }) => {
    setPwSubmitting(true)
    try {
      await updatePassword(new_password, current_password)
      toast.success('Password updated')
      pwForm.reset()
    } catch (e) {
      const field = PASSWORD_ERROR_FIELD[e.code]
      if (field) pwForm.setError(field, { message: e.userMessage }, { shouldFocus: true })
      else toast.error(e.userMessage ?? 'Couldn’t update your password. Try again.')
    } finally {
      setPwSubmitting(false)
    }
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Card as="form" onSubmit={(e) => e.preventDefault()} className="space-y-4">
        <h3 className="text-sm font-semibold">Display name</h3>
        <div>
          <Label htmlFor="display_name">Name</Label>
          <Input id="display_name" {...profileForm.register('display_name')} />
          <FieldError>{profileForm.formState.errors.display_name?.message}</FieldError>
        </div>
        <div>
          <Label htmlFor="email">Email</Label>
          <Input id="email" value={user?.email ?? ''} readOnly disabled />
          <p className="mt-1 text-xs text-fg-muted">Contact support to change your email.</p>
        </div>
        <div className="flex h-5 justify-end">
          <SaveStatus status={profileSave.status} onRetry={profileSave.retry} />
        </div>
      </Card>

      <Card as="form" onSubmit={pwForm.handleSubmit(onPassword)} className="space-y-4">
        <h3 className="text-sm font-semibold">Change password</h3>
        <div>
          <Label htmlFor="current_password">Current password</Label>
          <Input
            id="current_password"
            type="password"
            autoComplete="current-password"
            aria-invalid={pwErrors.current_password ? 'true' : undefined}
            aria-describedby={pwErrors.current_password ? 'current_password-error' : undefined}
            {...pwForm.register('current_password')}
          />
          <FieldError id="current_password-error">{pwErrors.current_password?.message}</FieldError>
        </div>
        <div>
          <Label htmlFor="new_password">New password</Label>
          <Input
            id="new_password"
            type="password"
            autoComplete="new-password"
            aria-invalid={pwErrors.new_password ? 'true' : undefined}
            aria-describedby={pwErrors.new_password ? 'new_password-error new_password-reqs' : 'new_password-reqs'}
            {...pwForm.register('new_password')}
          />
          <FieldError id="new_password-error">{pwErrors.new_password?.message}</FieldError>
          <PasswordRequirements id="new_password-reqs" password={pwForm.watch('new_password')} />
        </div>
        <div>
          <Label htmlFor="confirm">Confirm new password</Label>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            aria-invalid={pwErrors.confirm ? 'true' : undefined}
            aria-describedby={pwErrors.confirm ? 'confirm-error' : undefined}
            {...pwForm.register('confirm')}
          />
          <FieldError id="confirm-error">{pwErrors.confirm?.message}</FieldError>
        </div>
        <Button type="submit" loading={pwSubmitting}>
          Update password
        </Button>
      </Card>
    </div>
  )
}
