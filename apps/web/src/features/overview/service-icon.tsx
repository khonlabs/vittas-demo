import type { Service } from '@vitthas/contracts'
import { WebServiceIcon, WorkerIcon } from '~/icons'

export function ServiceIcon({ kind }: { kind: Service['kind'] }) {
  const Icon = kind === 'worker' ? WorkerIcon : WebServiceIcon
  return (
    <span className="grid size-8 shrink-0 place-items-center border bg-muted">
      <Icon />
    </span>
  )
}
