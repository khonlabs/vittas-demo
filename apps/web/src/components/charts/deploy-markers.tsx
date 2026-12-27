import { Link } from '@tanstack/react-router'
import type { Deploy } from '@vitthas/contracts'
import { cn } from 'cn'
import { DeployIcon } from '~/icons'
import { dateTime } from '~/lib/format'

type DeployMarkersProps = {
  deploys: Deploy[]
  x: (ts: number) => number
  width: number
  height: number
}

/** Deploy times with labels that open the before and after comparison. Drawn over a chart with the same time axis. */
export function DeployMarkers({ deploys, x, width, height }: DeployMarkersProps) {
  // Deploys so close that their labels would collide share one label
  const marks: { left: number; items: Deploy[] }[] = []
  for (const d of deploys) {
    const left = x(d.ts)
    if (left < 0 || left > width) continue
    const last = marks.at(-1)
    if (last && left - last.left < 120) last.items.push(d)
    else marks.push({ left, items: [d] })
  }
  return marks.map(({ left, items: [first, ...rest] }) => {
    const flip = left > width - 150
    return (
      <div key={first.id} className="pointer-events-none absolute top-0" style={{ left, height }}>
        <span className="absolute inset-y-0 w-px bg-foreground/60" />
        <Link
          to="/deploys/$deployId"
          params={{ deployId: first.id }}
          aria-label={`Deploy ${first.service} ${first.version}`}
          title={[first, ...rest].map((d) => `${d.service} ${d.version} on ${dateTime(d.ts)}`).join('\n')}
          className={cn(
            'pointer-events-auto absolute top-0 z-10 flex h-6 items-center gap-1.5 border border-foreground/60 bg-(--surface) px-2 text-xs font-medium whitespace-nowrap transition-colors hover:border-foreground hover:bg-muted',
            flip ? '-right-px' : 'left-0',
          )}
        >
          <DeployIcon className="size-3" />
          {first.version}
          {rest.length > 0 && ` +${rest.length}`}
        </Link>
      </div>
    )
  })
}
