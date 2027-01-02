import type { RouteCompare } from '@vittas/contracts'
import { ToneBadge } from '~/components/badges'
import { LayerBar } from '~/components/layers'
import { ms } from '~/lib/format'
import { totalOf } from '~/lib/layers'
import { describeChange, VERDICT } from '~/lib/route-change'

export const ChangeBadge = ({ route }: { route: RouteCompare }) => (
  <ToneBadge tone={VERDICT[route.verdict].tone}>
    <span className="inline-block first-letter:uppercase">{describeChange(route)}</span>
  </ToneBadge>
)

/** A typical request before and after, by layer and on one scale. */
export function LayerCompare({ route, className }: { route: RouteCompare; className?: string }) {
  const max = Math.max(totalOf(route.before.layers), totalOf(route.after.layers))
  return (
    <dl className="mt-2 text-xs">
      {(['before', 'after'] as const).map((side) => (
        <div key={side} className="grid grid-cols-[2.75rem_minmax(0,1fr)_3.75rem] items-center gap-2">
          <dt className="text-muted-foreground">{side === 'before' ? 'Before' : 'After'}</dt>
          <dd>
            <LayerBar layers={route[side].layers} max={max} className={className} />
          </dd>
          <dd className="text-right font-medium tabular-nums">{ms(totalOf(route[side].layers))}</dd>
        </div>
      ))}
    </dl>
  )
}
