import type { UsageKind, UsedByKind } from '@vitthas/contracts'
import { Panel } from '~/components/page'
import { bytes, count, percent } from '~/lib/format'
import { USAGE_KINDS } from '~/lib/usage-kinds'
import { KINDS, shareOf, totalOf } from './totals'

/** The same fill as in the charts, to look up what a part of a bar is. */
export const KindSwatch = ({ kind }: { kind: UsageKind }) => (
  <span aria-hidden className="size-3 shrink-0" style={{ background: USAGE_KINDS[kind].color }} />
)

/** What the month consists of, as parts of one bar. The numbers below are also the legend of the chart after it. */
export function Kinds({ kinds }: { kinds: UsedByKind }) {
  const total = totalOf(kinds).bytes
  return (
    <Panel>
      <div className="flex gap-0.5 px-4 pt-4" aria-hidden>
        {KINDS.filter((kind) => kinds[kind].bytes > 0).map((kind) => (
          <span
            key={kind}
            className="h-3 min-w-0.5"
            style={{ background: USAGE_KINDS[kind].color, flex: `${kinds[kind].bytes} 0 0` }}
          />
        ))}
      </div>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
        {KINDS.map((kind) => (
          <div key={kind} className="p-4">
            <dt className="flex items-center gap-2 text-xs text-muted-foreground">
              <KindSwatch kind={kind} /> {USAGE_KINDS[kind].label}
            </dt>
            <dd className="mt-1 text-base font-semibold">
              {bytes(kinds[kind].bytes)}
              <span className="block text-xs font-normal text-muted-foreground">
                {percent(shareOf(kinds[kind].bytes, total))}, {count(kinds[kind].records, 'record')}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}
