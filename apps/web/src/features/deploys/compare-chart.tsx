import { Link } from '@tanstack/react-router'
import type { RouteCompare } from '@vittas/contracts'
import { cn } from 'cn'
import { RouteName } from '~/components/badges'
import { List } from '~/components/page'
import { ChangeBadge } from '~/components/route-change'
import { count, int, ms, percent } from '~/lib/format'
import { LATENCY_TICKS, log } from '~/lib/scale'

const GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 @4xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_12rem]'

type CompareChartProps = { routes: RouteCompare[]; environment: string }

/** p95 before and after for each route on one log axis. The longer the line, the bigger the change. */
export function CompareChart({ routes, environment }: CompareChartProps) {
  const values = routes.filter((r) => r.verdict !== 'unsure').flatMap((r) => [r.before.p95, r.after.p95])
  const domain = [Math.min(...values) / 1.4, Math.max(...values) * 1.4] as const
  const at = log(domain, 0, 100).at
  const ticks = LATENCY_TICKS.filter((t) => t > domain[0] && t < domain[1])
  return (
    <div>
      <div className={cn(GRID, 'h-6 px-3 text-xs text-muted-foreground tabular-nums @max-4xl:hidden')}>
        <span>Route</span>
        <div className="relative">
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${at(t)}%` }}
            >
              {ms(t)}
            </span>
          ))}
        </div>
        <span className="text-right">Result</span>
      </div>
      <List>
        {routes.map((r) => (
          <li key={r.routeId} className={cn(GRID, 'list-row items-center')}>
            <div className="min-w-0">
              <Link
                to="/routes/$routeId"
                params={{ routeId: r.routeId }}
                search={{ environment }}
                className="row-link block truncate"
              >
                <RouteName method={r.method} path={r.path} />
              </Link>
              <p className="text-xs text-muted-foreground tabular-nums">
                {int(r.before.count)} and {count(r.after.count, 'request')}
              </p>
            </div>
            <div
              className={cn(
                'relative h-9 @max-4xl:col-span-2 @max-4xl:row-start-2 @max-4xl:mx-14',
                r.verdict === 'unsure' && '@max-4xl:hidden',
              )}
            >
              {ticks.map((t) => (
                <span
                  key={t}
                  aria-hidden
                  className="absolute inset-y-0 w-px bg-border"
                  style={{ left: `${at(t)}%` }}
                />
              ))}
              {r.verdict !== 'unsure' && <Dumbbell route={r} at={at} />}
            </div>
            <div className="flex flex-col items-end text-right">
              <ChangeBadge route={r} />
              <span className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                Failed {percent(r.before.errorRate)}, now {percent(r.after.errorRate)}
              </span>
            </div>
          </li>
        ))}
      </List>
    </div>
  )
}

function Dumbbell({
  route: { before, after, verdict },
  at,
}: {
  route: RouteCompare
  at: (v: number) => number
}) {
  const [a, b] = [at(before.p95), at(after.p95)]
  const moved = verdict === 'slower' || verdict === 'faster'
  const color = verdict === 'slower' ? 'var(--warn)' : verdict === 'faster' ? 'var(--good-ink)' : 'var(--dot)'
  const right = b >= a
  return (
    <div
      role="img"
      aria-label={`p95 before ${ms(before.p95)}, after ${ms(after.p95)}`}
      className="text-xs tabular-nums"
    >
      <span
        className="absolute top-1/2 h-1 -translate-y-1/2 opacity-50"
        style={{ background: color, left: `${Math.min(a, b)}%`, width: `${Math.abs(b - a)}%` }}
      />
      <span
        className="absolute top-1/2 size-3 -translate-1/2 border-2 bg-background"
        style={{ left: `${a}%`, borderColor: color }}
      />
      <span
        className="absolute top-1/2 size-3.5 -translate-1/2"
        style={{ background: color, left: `${b}%` }}
      />
      {moved && (
        <>
          <Value at={a} side={right ? 'left' : 'right'} muted>
            {ms(before.p95)}
          </Value>
          <Value at={b} side={right ? 'right' : 'left'}>
            {ms(after.p95)}
          </Value>
        </>
      )}
      {!moved && (
        <Value at={Math.max(a, b)} side="right" muted>
          {ms(after.p95)}
        </Value>
      )}
    </div>
  )
}

type ValueProps = { at: number; side: 'left' | 'right'; muted?: boolean; children: string }

const Value = ({ at, side, muted, children }: ValueProps) => (
  <span
    className={cn(
      'absolute top-1/2 -translate-y-1/2 whitespace-nowrap',
      muted ? 'text-muted-foreground' : 'font-semibold',
      side === 'left' && '-translate-x-full',
    )}
    style={{ left: `calc(${at}% ${side === 'left' ? '-' : '+'} 0.75rem)` }}
  >
    {children}
  </span>
)
