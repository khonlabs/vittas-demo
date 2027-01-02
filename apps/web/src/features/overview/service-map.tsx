import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Project, Stats, Work } from '@vittas/contracts'
import { failedOften } from '@vittas/core/situation'
import { frameworkLabel } from '@vittas/semantics'
import { cn } from 'cn'
import { type CSSProperties, useEffect, useId, useRef } from 'react'
import { LayerBar, LayerLegend } from '~/components/layers'
import { Section } from '~/components/page'
import { useIsLate } from '~/hooks/use-is-late'
import { DatabaseIcon, IssueIcon, OkIcon, QuietIcon } from '~/icons'
import { storeLabel } from '~/lib/data-stores'
import { count, ms, percent } from '~/lib/format'
import { totalOf } from '~/lib/issue-lists'
import { slowestOf } from '~/lib/layers'
import { queries } from '~/lib/queries'
import { useProject } from '~/lib/scope'
import type { Scope } from '~/lib/search'
import { useSpeedName } from '~/lib/speeds'
import { useAdvanced } from '~/lib/view'
import { WORK, workOf } from '~/lib/work'
import { layoutMap, type PlacedService } from './map-layout'
import { ServiceIcon } from './service-icon'

/** The map is laid out before anything is drawn, so the height of a card can't depend on its text. */
const CARD = { width: 248, height: 126, bothKinds: 20, layers: 20, stores: 32 }

const SERVICES_NOTE = 'A line leads to the service it calls. Click a service to see more.'

type ServiceMapProps = {
  scope: Scope
  /** The service whose panel is open. */
  open?: string
}

/** Every service on one canvas, with lines to the services it calls. On small screens the cards form a list. */
export function ServiceMap({ scope, open }: ServiceMapProps) {
  const advanced = useAdvanced()
  const { services } = useProject()
  const everyService = { ...scope, service: 'all' }
  const { data: overview } = useQuery(queries.overview(everyService))
  const { data: map } = useQuery({ ...queries.serviceMap(scope), throwOnError: false })
  const { data: issues } = useQuery({ ...queries.issues(everyService), throwOnError: false })

  const workIn = (id: string) => {
    const numbers = overview?.services.find(({ service }) => service === id)
    return numbers ? workOf(numbers) : []
  }
  const storesOf = (id: string) => map?.stores.filter(({ service }) => service === id) ?? []
  const placed = layoutMap(
    services.map(({ id }) => ({
      id,
      width: CARD.width,
      height:
        CARD.height +
        (workIn(id).length > 1 ? CARD.bothKinds : 0) +
        (advanced ? CARD.layers : 0) +
        (storesOf(id).length > 0 ? CARD.stores : 0),
    })),
    map?.calls ?? [],
  )
  return (
    <Section title="Services" note={SERVICES_NOTE} className="mt-section">
      <div className="overflow-hidden border">
        <div
          className={cn(
            'dot-grid overflow-x-auto p-4 md:p-6',
            // Room to scroll a card out from under the panel
            open && 'xl:scroll-pr-[calc(var(--side-panel)+1.5rem)] xl:pr-[calc(var(--side-panel)+1.5rem)]',
          )}
        >
          <div
            className="relative mx-auto md:h-(--height) md:w-(--width)"
            style={{ '--width': `${placed.width}px`, '--height': `${placed.height}px` } as CSSProperties}
          >
            <Calls {...placed} open={open} />
            <ul className="grid gap-3 md:contents">
              {placed.services.map((place) => (
                <ServiceCard
                  key={place.id}
                  place={place}
                  service={services.find(({ id }) => id === place.id)!}
                  version={overview?.services.find(({ service }) => service === place.id)?.version}
                  work={workIn(place.id)}
                  stores={storesOf(place.id).map(({ system }) => storeLabel(system))}
                  open={issues && totalOf(issues.open.filter(({ service }) => service === place.id))}
                  selected={place.id === open}
                  faded={scope.service !== 'all' && scope.service !== place.id}
                />
              ))}
            </ul>
          </div>
        </div>
        {advanced && (
          <div className="border-t bg-card px-4 py-2.5 max-md:hidden">
            <LayerLegend
              of={services.flatMap(({ id }) => workIn(id).map(({ layers }) => slowestOf(layers).times))}
            />
          </div>
        )}
      </div>
    </Section>
  )
}

/** The panel of each service lists the same calls as text. */
function Calls({ calls, width, height, open }: ReturnType<typeof layoutMap> & { open?: string }) {
  const arrow = useId()
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      className="pointer-events-none absolute inset-0 overflow-visible max-md:hidden"
    >
      <defs>
        <marker id={arrow} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={8} markerHeight={8} orient="auto">
          <path d="M1,1L7,4L1,7" fill="none" stroke="context-stroke" strokeWidth={1.25} />
        </marker>
      </defs>
      {calls.map(({ from, to, path }) => (
        <path
          key={`${from} ${to}`}
          d={path}
          fill="none"
          stroke={open === from || open === to ? 'var(--foreground)' : 'var(--dot)'}
          strokeWidth={1.5}
          markerEnd={`url(#${arrow})`}
          className="transition-[stroke] duration-200"
        />
      ))}
    </svg>
  )
}

type Open = ReturnType<typeof totalOf>

type ServiceCardProps = {
  place: PlacedService
  service: Project['services'][number]
  /** The one that ran last in this period. */
  version?: string
  work: ReturnType<typeof workOf>
  stores: string[]
  /** Its open issues. Missing while they are unknown. */
  open?: Open
  selected: boolean
  faded: boolean
}

function ServiceCard({
  place,
  service,
  version,
  work: [stats, other],
  stores,
  open,
  selected,
  faded,
}: ServiceCardProps) {
  const advanced = useAdvanced()
  const nameOf = useSpeedName()
  const isLate = useIsLate('group-errors', 'detect-issues')
  // The number and the bar are about the same request
  const bar = stats && advanced ? slowestOf(stats.layers) : undefined
  const speed = bar?.speed ?? 'p50'
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [selected])
  return (
    <li
      ref={ref}
      style={
        {
          '--x': `${place.x}px`,
          '--y': `${place.y}px`,
          '--width': `${place.width}px`,
          '--height': `${place.height}px`,
        } as CSSProperties
      }
      className={cn(
        'relative flex flex-col overflow-hidden border bg-card transition-[border-color,opacity] duration-200 hover:border-input md:absolute md:top-(--y) md:left-(--x) md:h-(--height) md:w-(--width)',
        selected && 'border-primary ring-1 ring-primary hover:border-primary',
        faded && 'opacity-50',
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 p-3.5">
        <div className="flex items-center gap-2.5">
          <ServiceIcon
            kind={service.kind}
            className={stats && open && HEALTH[healthOf(open, stats, isLate)].icon}
          />
          <div className="min-w-0 leading-tight">
            <Link
              to="."
              search={(prev) => ({ ...prev, open: service.id })}
              resetScroll={false}
              className="row-link block truncate font-medium"
            >
              {service.id}
            </Link>
            <p className="truncate text-xs text-muted-foreground">
              {frameworkLabel(service.framework)} {version}
            </p>
          </div>
        </div>
        {stats ? (
          <>
            <div className="space-y-1 text-xs whitespace-nowrap tabular-nums">
              <Health open={open} stats={stats} work={stats.work} isLate={isLate} />
              <p className="text-muted-foreground">
                {nameOf(speed)} {ms(stats[speed])}, {percent(stats.errorRate)} failed
              </p>
              {other && (
                <p className="truncate text-muted-foreground">
                  Also {count(other.count, WORK[other.work].noun)}, {percent(other.errorRate)} failed
                </p>
              )}
            </div>
            {bar && <LayerBar layers={bar.times} speed={speed} className="h-1.5" />}
          </>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <QuietIcon className="size-3.5" /> No requests in this period
          </p>
        )}
      </div>
      {stores.length > 0 && (
        <p className="flex h-8 shrink-0 items-center gap-1.5 border-t bg-muted px-3.5 text-xs text-muted-foreground">
          <DatabaseIcon className="size-3.5 text-(--l-db)" />
          <span className="truncate">{stores.join(', ')}</span>
        </p>
      )}
    </li>
  )
}

const HEALTH = {
  broken: { icon: 'bg-critical-soft text-critical-ink', text: 'font-medium text-critical-ink' },
  worthALook: { icon: 'bg-warn-soft text-warn-ink', text: 'font-medium text-warn-ink' },
  fine: { icon: 'bg-good-soft text-good-ink', text: '' },
  unknown: { icon: '', text: '' },
}

const hasFailed = ({ count, errorRate }: Stats) =>
  failedOften({ count, failures: Math.round(count * errorRate) })

/** The worst of its open issues decides. One that the app handled by itself is no trouble. Requests can also fail without any. */
function healthOf({ urgent, broken }: Open, stats: Stats, isLate: boolean): keyof typeof HEALTH {
  if (broken > 0 || hasFailed(stats)) return 'broken'
  if (urgent > 0) return 'worthALook'
  return isLate ? 'unknown' : 'fine'
}

type HealthProps = { open?: Open; stats: Stats; work: Work; isLate: boolean }

function Health({ open, stats, work, isLate }: HealthProps) {
  // Keeps its line, so nothing moves when the number arrives
  if (!open) return <p>&nbsp;</p>
  const health = healthOf(open, stats, isLate)
  if (health === 'unknown') return <p>No issues known</p>
  return (
    <p className={cn('flex items-center gap-1', HEALTH[health].text)}>
      {health === 'fine' ? (
        <>
          <OkIcon className="size-3.5 text-good-ink" />{' '}
          {open.handled > 0 ? count(open.handled, 'handled error') : 'No issues'}
        </>
      ) : (
        <>
          <IssueIcon className="size-3.5" />{' '}
          {open.urgent > 0 ? count(open.count, 'issue') : `Many ${WORK[work].noun}s failed`}
        </>
      )}
    </p>
  )
}
