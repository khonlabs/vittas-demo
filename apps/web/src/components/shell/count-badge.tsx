import { cn } from 'cn'

type CountBadgeProps = { count: number; urgent?: boolean; className?: string }

/** How many things wait for someone. Red when they can't wait. */
export const CountBadge = ({ count, urgent, className }: CountBadgeProps) => (
  <span
    className={cn(
      'grid h-4.5 min-w-4.5 shrink-0 place-items-center px-1 text-[11px] leading-none font-medium tabular-nums',
      urgent ? 'bg-critical-strong text-white!' : 'bg-accent',
      className,
    )}
  >
    {count}
  </span>
)
