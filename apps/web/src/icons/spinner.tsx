import { cn } from 'cn'
import type { Icon } from './draw'

/** Clockwise from the top left. */
const RING = [
  [0, 0],
  [6, 0],
  [12, 0],
  [12, 6],
  [12, 12],
  [6, 12],
  [0, 12],
  [0, 6],
] as const

/** Something is loading. A square can't spin nicely, so a light runs around it. */
export const SpinnerIcon: Icon = ({ className, ...props }) => (
  <svg
    aria-hidden
    width={16}
    height={16}
    viewBox="0 0 16 16"
    fill="currentColor"
    className={cn('shrink-0', className)}
    {...props}
  >
    {RING.map(([x, y], i) => (
      <rect
        key={i}
        x={x}
        y={y}
        width={4}
        height={4}
        className="animate-chase opacity-20"
        style={{ animationDelay: `${(i - RING.length) / RING.length}s` }}
      />
    ))}
  </svg>
)
