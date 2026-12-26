import { type Layer, LayerSchema, type LayerTimes } from '@vitthas/contracts'
import { cn } from 'cn'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { ms, percent } from '~/lib/format'
import { LAYERS, presentLayers, totalOf } from '~/lib/layers'

/** The layers of the app's own work. In gray, the others look like the text next to them. */
const HUES: Layer[] = ['handler', 'provider', 'db']

export function LayerIcon({ layer, className }: { layer: Layer; className?: string }) {
  const { Icon, color } = LAYERS[layer]
  return <Icon className={cn('size-3.5', className)} style={HUES.includes(layer) ? { color } : undefined} />
}

/** The same fill as in the bars, to look up what a part of a bar is. */
export const LayerSwatch = ({ layer }: { layer: Layer }) => (
  <span aria-hidden className="inline-block size-3 shrink-0" style={{ background: LAYERS[layer].fill }} />
)

export function LayerTag({ layer }: { layer: Layer }) {
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs whitespace-nowrap">
      <LayerSwatch layer={layer} />
      {layer}
    </span>
  )
}

export function LayerLegend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {LayerSchema.options.map((l) => (
        <li key={l} title={LAYERS[l].hint}>
          <LayerTag layer={l} />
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

/** Time split by layer. It looks the same on every page. Hover for the numbers. */
export function LayerBar({ layers, max, className }: LayerBarProps) {
  const total = totalOf(layers)
  const parts = presentLayers(layers)
  const summary = parts.map(({ layer, time }) => `${layer} ${ms(time)}`).join(', ')
  return (
    <Tooltip>
      <TooltipTrigger
        render={<div role="img" aria-label={`Time by layer: ${summary}`} className="w-full py-1.5" />}
      >
        <div
          className={cn('flex h-2 gap-0.5 overflow-hidden', className)}
          style={{ width: `${max ? Math.max(2, (total / max) * 100) : 100}%` }}
        >
          {parts.map(({ layer, time }) => (
            <span
              key={layer}
              className="min-w-px"
              style={{ background: LAYERS[layer].fill, flex: `${time} 0 0` }}
            />
          ))}
        </div>
      </TooltipTrigger>
      <TooltipContent className="block w-60 p-2.5">
        {parts.map(({ layer, time }) => (
          <div key={layer} className="flex items-center justify-between gap-3 py-0.5">
            <LayerTag layer={layer} />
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
