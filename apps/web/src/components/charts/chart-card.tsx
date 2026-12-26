import { cn } from 'cn'
import type { ReactNode } from 'react'

type ChartCardProps = {
  title: ReactNode
  /** What the marks mean, with their `Key`. */
  note?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}

/** A chart with its heading. */
export const ChartCard = ({ title, note, actions, className, children }: ChartCardProps) => (
  <section className={cn('min-w-0 border bg-card p-4', className)}>
    <div className="mb-2 flex items-start justify-between gap-x-4">
      <div className="min-w-0">
        <h2 className="text-base leading-snug font-semibold">{title}</h2>
        {note && <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">{note}</div>}
      </div>
      {actions}
    </div>
    {children}
  </section>
)
