import type { ReactNode } from 'react'
import { int } from '~/lib/format'

/** The name of a choice and how much is behind it. */
export const Counted = ({ n, children }: { n?: number; children: ReactNode }) => (
  <>
    {children}{' '}
    {n !== undefined && <span className="ml-1 text-xs text-muted-foreground tabular-nums">{int(n)}</span>}
  </>
)
