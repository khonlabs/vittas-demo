import type { Layer, LayerTimes } from '@vittas/contracts'
import { cn } from 'cn'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ms, percent } from '~/lib/format'
import { presentSlices, type Slice, sliceOf, slicesFor, timeIn, totalOf } from '~/lib/layers'
import { useAdvanced } from '~/lib/view'

/** The layers of the app's own work. In gray, the others look like the text next to them. */
const HUES: Layer[] = ['handler', 'provider', 'db']

export function LayerIcon({ layer, className }: { layer: Layer; className?: string }) {
  const { Icon, color } = sliceOf(layer, useAdvanced())
  return <Icon className={cn('size-3.5', className)} style={HUES.includes(layer) ? { color } : undefined} />
}

/** The same fill as in the bars, to look up what a part of a bar is. */
export const SliceSwatch = ({ slice }: { slice: Slice }) => (
  <span aria-hidden className="inline-block size-3 shrink-0" style={{ background: slice.fill }} />
)

export const SliceTag = ({ slice }: { slice: Slice }) => (
  <span className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap">
    <SliceSwatch slice={slice} />
    {slice.label}
  </span>
)

/** A layer, under the name that this view gives it. */
export const LayerTag = ({ layer }: { layer: Layer }) => <SliceTag slice={sliceOf(layer, useAdvanced())} />

/** Names the colors of the bars on this page. A color that isn't in any of them would only raise questions. */
export function LayerLegend({ of: bars }: { of: LayerTimes[] }) {
  const slices = slicesFor(useAdvanced()).filter((slice) => bars.some((times) => timeIn(slice, times) > 0))
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {slices.map((slice) => (
        <li key={slice.id} title={slice.hint}>
          <SliceTag slice={slice} />
        </li>
      ))}
    </ul>
  )
}

type LayerBarProps = {
  layers: LayerTimes
  /** The time that fills the whole width, for comparing several bars. */
  max?: number
  className?: string
}

/** Where the time went. It looks the same on every page. Hover for the numbers. */
export function LayerBar({ layers, max, className }: LayerBarProps) {
  const total = totalOf(layers)
  const parts = presentSlices(layers, useAdvanced())
  // Of a stream without the time of its answer, nothing is known
  if (parts.length === 0) return null
  const summary = parts.map(({ slice, time }) => `${slice.label} ${ms(time)}`).join(', ')
  return (
    <Tooltip>
      <TooltipTrigger
        render={<div role="img" aria-label={`Where the time went: ${summary}`} className="w-full py-1.5" />}
      >
        <div
          className={cn('flex h-2 gap-0.5 overflow-hidden', className)}
          style={{ width: `${max ? Math.max(2, (total / max) * 100) : 100}%` }}
        >
          {parts.map(({ slice, time }) => (
            <span
              key={slice.id}
              className="min-w-px"
              // As percentages, because parts that add up to less than 1 don't fill the bar
              style={{ background: slice.fill, flex: `${(time / total) * 100} 0 0` }}
            />
          ))}
        </div>
      </TooltipTrigger>
      <TooltipContent className="block w-60 p-2.5">
        {parts.map(({ slice, time }) => (
          <div key={slice.id} className="flex items-center justify-between gap-3 py-0.5">
            <SliceTag slice={slice} />
            <span className="tabular-nums">
              <span className="font-medium">{ms(time)}</span>{' '}
              <span className="inline-block w-9 text-right text-muted-foreground">
                {percent(time / total)}
              </span>
            </span>
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

/** Where most of the time went, in words. */
export function MostTime({ layers }: { layers: LayerTimes }) {
  const parts = presentSlices(layers, useAdvanced())
  if (parts.length === 0) return null
  const { slice, time } = parts.reduce((a, b) => (b.time > a.time ? b : a))
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
      <SliceSwatch slice={slice} />
      {slice.label}{' '}
      <span className="text-muted-foreground tabular-nums">{percent(time / totalOf(layers))}</span>
    </span>
  )
}
