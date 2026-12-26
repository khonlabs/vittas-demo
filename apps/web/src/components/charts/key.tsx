import type { ReactNode } from 'react'

/** Names the color of something in a chart. */
export const Key = ({ color, children }: { color: string; children: ReactNode }) => (
  <span className="inline-flex items-center gap-1.5">
    <span aria-hidden className="size-2 shrink-0" style={{ background: color }} />
    {children}
  </span>
)
