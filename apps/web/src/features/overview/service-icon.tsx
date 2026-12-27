import type { Service } from '@vitthas/contracts'
import { cn } from 'cn'
import { WebServiceIcon, WorkerIcon } from '~/icons'

type ServiceIconProps = {
  kind: Service['kind']
  /** Its colors, when the place says how the service is doing. */
  className?: string
}

export function ServiceIcon({ kind, className }: ServiceIconProps) {
  const Icon = kind === 'worker' ? WorkerIcon : WebServiceIcon
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center', className ?? 'border bg-muted')}>
      <Icon />
    </span>
  )
}
