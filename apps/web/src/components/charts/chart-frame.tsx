import { cn } from 'cn'
import type { ReactNode } from 'react'

type ChartFrameProps = {
  title: ReactNode
  /** What the marks mean, with their `Key`. */
  note?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}

/** A chart with its heading. */
export const ChartFrame = ({ title, note, actions, className, children }: ChartFrameProps) => (
  <section className={cn('min-w-0', className)}>
    <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-1">
      <h2 className="text-base leading-snug font-semibold">{title}</h2>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {note}
        {actions}
      </div>
    </div>
    {children}
  </section>
)
