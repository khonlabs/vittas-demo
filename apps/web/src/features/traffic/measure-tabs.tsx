import type { BreakdownMeasure, Traffic } from '@vitthas/contracts'
import { cn } from 'cn'
import { MeasureNumber } from '~/components/measure-number'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { MEASURE_ORDER } from '~/lib/measures'

type MeasureTabsProps = {
  traffic: Traffic
  value: BreakdownMeasure
  onChange: (measure: BreakdownMeasure) => void
}

/** The numbers of the period. Each one is a button that shows it over time below. */
export const MeasureTabs = ({ traffic, value, onChange }: MeasureTabsProps) => (
  <ToggleGroup
    aria-label="Show over time"
    value={[value]}
    onValueChange={([next]) => next && onChange(next as BreakdownMeasure)}
    spacing={0}
    className="grid w-full grid-cols-2 items-stretch border-y lg:grid-cols-4"
  >
    {MEASURE_ORDER.map((measure) => {
      const picked = measure === value
      return (
        <ToggleGroupItem
          key={measure}
          value={measure}
          className={cn(
            'relative flex h-auto flex-col items-start justify-start gap-0 px-3! py-4 text-left font-normal whitespace-normal sm:px-4!',
            // Two rows of two on a phone, then one row
            'max-lg:nth-[n+3]:border-t max-lg:even:border-l lg:not-first:border-l',
            'aria-pressed:bg-muted/60',
          )}
        >
          {picked && <span className="absolute inset-x-0 -top-px h-0.5 bg-primary" />}
          <MeasureNumber measure={measure} traffic={traffic} />
        </ToggleGroupItem>
      )
    })}
  </ToggleGroup>
)
