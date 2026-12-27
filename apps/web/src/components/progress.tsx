import type { ReactNode } from 'react'
import { percent } from '~/lib/format'

type ProgressProps = {
  label: string
  /** From 0 to 1 */
  ratio: number
  children?: ReactNode
}

/** How far something is that takes minutes and has an end. The note below it says what people have to do meanwhile. */
export const Progress = ({ label, ratio, children }: ProgressProps) => (
  <div>
    <p className="mb-2 flex justify-between gap-4">
      {label} <strong className="font-semibold tabular-nums">{percent(ratio)}</strong>
    </p>
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
      className="h-1.5 bg-accent"
    >
      <span className="block h-full bg-primary" style={{ width: `${ratio * 100}%` }} />
    </div>
    {children && <p className="mt-2 text-xs text-pretty text-muted-foreground">{children}</p>}
  </div>
)
