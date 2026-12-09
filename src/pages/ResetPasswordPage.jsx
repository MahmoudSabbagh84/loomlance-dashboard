import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/Label'
import { FieldError } from '@/components/ui/FieldError'
import { Card } from '@/components/ui/Card'
import { AuthShell } from '@/features/auth/AuthShell'
import { PasswordRequirements } from '@/features/auth/PasswordRequirements'
import * as auth from '@/api/auth'
import { newPasswordSchema } from '@/lib/password'

const schema = z.object({
  password: newPasswordSchema,
  confirm: z.string(),
}).refine((d) => d.password === d.confirm, { message: 'Passwords don’t match.', path: ['confirm'] })

// Supabase rejections about the chosen password belong under the password field.
const PASSWORD_FIELD_CODES = new Set(['PASSWORD_WEAK', 'PASSWORD_BREACHED', 'SAME_PASSWORD'])

export default function ResetPasswordPage() {
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)
  const [linkExpired, setLinkExpired] = useState(false)
  const { register, handleSubmit, setError, watch, formState: { errors } } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { password: '', confirm: '' },
  })

  const onSubmit = async ({ password }) => {
    setSubmitting(true)
    try {
      await auth.updatePassword(password)
      toast.success('Password updated')
      navigate('/login', { replace: true })
    } catch (e) {
      if (e.code === 'SESSION_EXPIRED') setLinkExpired(true)
      else if (PASSWORD_FIELD_CODES.has(e.code)) setError('password', { message: e.userMessage }, { shouldFocus: true })
      else toast.error(e.userMessage || 'Couldn’t update your password. Try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthShell>
      <Card padding="lg" className="shadow-xl shadow-black/20">
        <h1 className="mb-5 text-xl font-semibold tracking-tight">Set a new password</h1>
        {linkExpired ? (
          <div role="alert" className="mb-4 flex items-start gap-2.5 rounded-md border border-danger/30 bg-danger/10 p-3">
            <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
            <p className="text-sm text-fg">
              This reset link has expired or was already used.{' '}
              <Link to="/forgot-password" className="font-medium text-primary hover:underline">
                Request a new link
              </Link>
            </p>
          </div>
        ) : null}
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3.5">
          <div>
            <Label htmlFor="password" required>New password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              aria-invalid={errors.password ? 'true' : undefined}
              aria-describedby={errors.password ? 'password-error password-reqs' : 'password-reqs'}
              {...register('password')}
            />
            <FieldError id="password-error">{errors.password?.message}</FieldError>
            <PasswordRequirements id="password-reqs" password={watch('password')} />
          </div>
          <div>
            <Label htmlFor="confirm" required>Confirm new password</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              aria-invalid={errors.confirm ? 'true' : undefined}
              aria-describedby={errors.confirm ? 'confirm-error' : undefined}
              {...register('confirm')}
            />
            <FieldError id="confirm-error">{errors.confirm?.message}</FieldError>
          </div>
          <Button type="submit" className="w-full" loading={submitting}>Update password</Button>
        </form>
      </Card>
    </AuthShell>
  )
}
