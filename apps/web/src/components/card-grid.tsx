import { cn } from 'cn'
import type { ComponentProps } from 'react'

/** Things that each have a picture of their own, side by side. How many fit in a row depends on what is in a `Card`. */
export const CardGrid = ({ className, ...props }: ComponentProps<'ul'>) => (
  <ul className={cn('grid gap-4', className)} {...props} />
)

/** Clickable as a whole through the `row-link` in it. */
export const Card = ({ className, ...props }: ComponentProps<'li'>) => (
  <li
    className={cn(
      'surface-card relative flex min-w-0 flex-col overflow-hidden border transition-colors hover:border-input',
      className,
    )}
    {...props}
  />
)
