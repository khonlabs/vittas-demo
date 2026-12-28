import { Link } from '@tanstack/react-router'
import type { Deploy } from '@vittas/contracts'
import { cn } from 'cn'
import { DeployIcon } from '~/icons'
import { useOnEnvironment } from '~/lib/environments'
import { dateTime } from '~/lib/format'
import { placeLabels } from './deploy-labels'

type DeployMarkersProps = {
  deploys: Deploy[]
  x: (ts: number) => number
  width: number
  height: number
}

/** Deploy times with labels that open the before and after comparison. Drawn over a chart with the same time axis. */
export function DeployMarkers({ deploys, x, width, height }: DeployMarkersProps) {
  const onEnvironment = useOnEnvironment()
  const shown = deploys
    .map((deploy) => ({
      ...deploy,
      at: x(deploy.ts),
      label: `${deploy.version}${onEnvironment(deploy.environment)}`,
    }))
    .filter(({ at }) => at >= 0 && at <= width)
  return placeLabels(shown, width).map(({ at, size, flip, items: [first, ...rest] }) => (
    <div key={first.id} className="pointer-events-none absolute top-0" style={{ left: at, height }}>
      <span className="absolute inset-y-0 w-px bg-foreground/60" />
      <Link
        to="/deploys/$deployId"
        params={{ deployId: first.id }}
        aria-label={`Deploy ${first.service} ${first.label}`}
        title={[first, ...rest].map((d) => `${d.service} ${d.label}, ${dateTime(d.ts)}`).join('\n')}
        className={cn(
          'pointer-events-auto absolute top-0 z-10 flex h-6 w-max items-center gap-1.5 border border-foreground/60 bg-(--surface) px-2 text-xs font-medium whitespace-nowrap transition-colors hover:border-foreground hover:bg-muted',
          flip ? '-right-px' : 'left-0',
        )}
        style={{ maxWidth: size }}
      >
        <DeployIcon className="size-3 shrink-0" />
        <span className="truncate">{first.label}</span>
        {rest.length > 0 && `+${rest.length}`}
      </Link>
    </div>
  ))
}
