import { Check, Circle } from 'lucide-react'
import { cn } from '@/components/ui/cn'
import { checkPasswordRules } from '@/lib/password'

// Live checklist under a new-password field. Status is carried by icon shape and a screen-reader
// suffix, not by color alone; the input points here with aria-describedby.
export function PasswordRequirements({ id, password }) {
  return (
    <ul
      id={id}
      aria-label="Password requirements"
      className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 rounded-md bg-bg-muted p-3 text-xs"
    >
      {checkPasswordRules(password).map((rule) => (
        <li key={rule.id} className={cn('flex items-start gap-1.5', rule.met ? 'text-fg' : 'text-fg-muted')}>
          {rule.met ? (
            <Check aria-hidden className="mt-px size-3.5 shrink-0 text-success" strokeWidth={2.5} />
          ) : (
            <Circle aria-hidden className="mt-px size-3.5 shrink-0 text-fg-subtle" />
          )}
          {rule.label}
          <span className="sr-only">{rule.met ? ' (met)' : ' (not met)'}</span>
        </li>
      ))}
    </ul>
  )
}
