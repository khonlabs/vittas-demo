import { Link } from '@tanstack/react-router'
import type { Used } from '@vitthas/contracts'
import { addUp } from '@vitthas/core/usage'
import { hierarchy, treemap, treemapBinary } from 'd3-hierarchy'
import { useState } from 'react'
import { RouteName } from '~/components/badges'
import { Tip } from '~/components/charts/tip'
import { useWidth } from '~/hooks/use-width'
import { bytes, count, percent } from '~/lib/format'
import type { RouteRow } from './route-usage'
import { shareOf } from './totals'

const HEIGHT = 340
/** More blocks than this are too small to point at. The list below has them. */
const BLOCKS_SHOWN = 30

type Block = {
  key: string
  bytes: number
  /** Missing for what is not one route, which has a label */
  route?: RouteRow
  label?: string
}

type TreemapProps = { routes: RouteRow[]; unlistedBytes: number; noRouteBytes: number; total: Used }

/** Every stored byte of the month as one area. The list below has the same links, so the keyboard skips the blocks. */
export function Treemap({ routes, unlistedBytes, noRouteBytes, total }: TreemapProps) {
  const [ref, width] = useWidth<HTMLDivElement>(1200)
  const [hovered, setHovered] = useState<string | null>(null)
  const shown = routes.toSorted((a, b) => b.bytes - a.bytes).slice(0, BLOCKS_SHOWN)
  const otherBytes = unlistedBytes + addUp(routes).bytes - addUp(shown).bytes
  const blocks: Block[] = [
    ...shown.map((route) => ({ key: `${route.project}/${route.id}`, bytes: route.bytes, route })),
    { key: 'other', bytes: otherBytes, label: 'Other routes' },
    { key: 'none', bytes: noRouteBytes, label: 'Outside of requests' },
  ].filter((block) => block.bytes > 0)
  const areas = treemap<{ children: Block[] } | Block>()
    // Keeps the order, so what is not a route stays at the end
    .tile(treemapBinary)
    .size([width, HEIGHT])
    .paddingInner(2)(
      hierarchy<{ children: Block[] } | Block>({ children: blocks }).sum((node) =>
        'bytes' in node ? node.bytes : 0,
      ),
    )
    .leaves()
    .map(({ data, x0, y0, x1, y1 }) => ({
      ...(data as Block),
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
    }))
  const tip = areas.find(({ key }) => key === hovered)
  return (
    <div ref={ref} className="relative" style={{ height: HEIGHT }} onPointerLeave={() => setHovered(null)}>
      <ul aria-label="Routes and jobs by size">
        {areas.map(({ key, x, y, ...area }) => (
          <li
            key={key}
            className="absolute overflow-hidden"
            style={{ left: x, top: y, width: area.width, height: area.height }}
            onPointerEnter={() => setHovered(key)}
          >
            <BlockContent {...area} />
          </li>
        ))}
      </ul>
      {tip && (
        <Tip x={Math.min(tip.x + tip.width / 2, width)} y={tip.y + tip.height / 2} width={width}>
          {tip.route ? (
            <>
              <RouteName method={tip.route.method} path={tip.route.path} />
              <p className="text-muted-foreground">
                {tip.route.source}, {count(tip.route.calls, 'call')}
              </p>
            </>
          ) : (
            <p>{tip.label}</p>
          )}
          <p>
            <span className="font-medium">{bytes(tip.bytes)}</span>,{' '}
            {percent(shareOf(tip.bytes, total.bytes))} of the month
          </p>
        </Tip>
      )}
    </div>
  )
}

/** Only the lines that fit into a block are written. A block without any still says what it is on hover. */
const LINE_HEIGHT = 16
const PADDING = 16
const TEXT_MIN_WIDTH = 64

type BlockContentProps = Pick<Block, 'route' | 'label' | 'bytes'> & { width: number; height: number }

function BlockContent({ route, label, bytes: size, width, height }: BlockContentProps) {
  const lines = width < TEXT_MIN_WIDTH ? 0 : Math.floor((height - PADDING) / LINE_HEIGHT)
  const text = (
    <>
      {lines > 0 && <span className="block truncate font-medium">{route ? route.path : label}</span>}
      {lines > 1 && <span className="block truncate tabular-nums">{bytes(size)}</span>}
      {lines > 2 && route && <span className="block truncate text-muted-foreground">{route.service}</span>}
    </>
  )
  if (!route)
    return <span className="block size-full bg-muted p-2 text-xs/4 text-muted-foreground">{text}</span>
  return (
    <Link
      to="/routes/$routeId"
      params={{ routeId: route.id }}
      search={{ project: route.project, service: undefined }}
      tabIndex={-1}
      aria-label={`${route.method} ${route.path}`}
      className="block size-full p-2 text-xs/4 transition-[filter] hover:brightness-95 dark:hover:brightness-125"
      style={{ background: route.method === 'JOB' ? JOB_FILL : REQUEST_FILL }}
    >
      {text}
    </Link>
  )
}

/** Tints of the colors of requests and jobs, light enough for text on top. */
const REQUEST_FILL = 'color-mix(in oklab, var(--u-request) 12%, var(--surface))'
const JOB_FILL = 'color-mix(in oklab, var(--u-job) 20%, var(--surface))'
