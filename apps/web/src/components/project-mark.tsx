import { cn } from 'cn'
import type { CSSProperties } from 'react'
import { firstLetter } from '~/lib/format'

/** A project keeps its color, so people find theirs before they read. The letter tells apart two that share one. */
function colorOf(name: string) {
  let hash = 0
  for (const letter of name) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0
  return `var(--line-${(hash % 5) + 1})`
}

type ProjectMarkProps = { name: string; className?: string }

export const ProjectMark = ({ name, className }: ProjectMarkProps) => (
  <span
    aria-hidden
    style={{ '--mark': colorOf(name) } as CSSProperties}
    className={cn(
      'grid size-7 shrink-0 place-items-center border border-(--mark) bg-(--mark)/25 text-xs font-semibold text-foreground',
      className,
    )}
  >
    {firstLetter(name)}
  </span>
)
