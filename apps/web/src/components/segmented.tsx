import { cn } from 'cn'
import type { ReactNode } from 'react'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'

const LOOKS = {
  /** For a filter or a setting, next to other controls. */
  buttons: {
    group: 'h-8 border bg-muted p-0.5',
    item: 'h-full px-2.5! aria-pressed:font-medium',
    marker: 'inset-0 bg-card ring-1 ring-border dark:bg-border',
  },
  /** For what the list below shows. The line runs as wide as the list, and on a phone the tabs scroll. */
  tabs: {
    group: 'h-10 w-full justify-start gap-6 overflow-x-auto border-b [scrollbar-width:none] max-sm:gap-4',
    item: 'h-10 flex-none! px-0! text-sm! hover:text-foreground! aria-pressed:font-medium',
    marker: 'inset-x-0 bottom-0 h-0.5 bg-primary',
  },
}

type SegmentedProps<T extends string> = {
  label: string
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (value: T) => void
  look?: keyof typeof LOOKS
  className?: string
}

/** Pick one of a few options. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  look = 'buttons',
  className,
}: SegmentedProps<T>) {
  const { group, item, marker } = LOOKS[look]
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={([next]) => next && onChange(next as T)}
      spacing={0}
      className={cn(group, className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn(
            'relative flex-auto text-muted-foreground hover:bg-transparent aria-pressed:bg-transparent aria-pressed:text-foreground',
            item,
          )}
        >
          {o.value === value && <span className={cn('absolute', marker)} />}
          <span className="relative">{o.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
