import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Bucket, Deploy, Points } from '@vittas/contracts'
import { completeBars } from '@vittas/core/time-range'
import { type PointerEvent, useRef, useState } from 'react'
import { PLOT_LEFT, plotTop, TimeAxis, TIMES_HEIGHT, ValueAxis } from '~/components/charts/axes'
import { DeployMarkers } from '~/components/charts/deploy-markers'
import type { Period } from '~/components/charts/pick-time'
import { Tip } from '~/components/charts/tip'
import { useRowsOfPanel } from '~/components/side-panel'
import { useWidth } from '~/hooks/use-width'
import { barTime, count, dateTimeSec, int, ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import {
  type Domain,
  INCOMPLETE_OPACITY,
  LATENCY_DOMAIN,
  LATENCY_TICKS,
  linear,
  linePath,
  log,
  niceMax,
  type Point,
  splitLine,
} from '~/lib/scale'
import { useProject } from '~/lib/scope'
import { RequestCloudCanvas } from './request-cloud-canvas'

/** Room for the name of the line at its end */
const RIGHT = 32
const VOLUME = 44
const GAP = 12
const DRAG_MIN = 5

/** Without min or max, that side has no limit. */
export type Region = Period & { min?: number; max?: number }
type Rect = { x0: number; x1: number; y0: number; y1: number }

type RequestCloudProps = {
  points?: Points
  buckets: Bucket[]
  bucketMs: number
  completeUntil: number
  deploys: Deploy[]
  height?: number
  /** The current selection, kept visible on the chart. */
  region?: Region
  onSelectRegion: (region: Region) => void
}

/**
 * Each dot is one request. The vertical axis is response time on a log scale, with request counts below on the same time axis.
 * Click a dot to open its request, or drag to select the requests in an area.
 */
export function RequestCloud({
  points,
  buckets,
  bucketMs,
  completeUntil,
  deploys,
  height = 330,
  region,
  onSelectRegion,
}: RequestCloudProps) {
  const navigate = useNavigate()
  const rows = useRowsOfPanel()
  const [ref, width] = useWidth<HTMLDivElement>(900)
  const from = buckets[0].ts
  const to = from + bucketMs * buckets.length
  const domain: Domain = [from, to]
  const complete = completeBars({ from, bucketMs, buckets: buckets.length, completeUntil })
  const [cursor, setCursor] = useState<{ x: number; y: number; touch: boolean } | null>(null)
  const [draft, setDraft] = useState<Rect | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)

  const top = plotTop(deploys)
  const right = width - RIGHT
  const volumeBottom = height - TIMES_HEIGHT
  const plotBottom = volumeBottom - VOLUME - GAP
  const x = linear(domain, PLOT_LEFT, right)
  const y = log(LATENCY_DOMAIN, plotBottom, top)

  const nearest = (at: { x: number; y: number; touch: boolean }) => {
    if (!points) return null
    let best = -1
    let bestDistance = (at.touch ? 26 : 12) ** 2
    for (let i = 0; i < points.ts.length; i++) {
      const dx = x.at(points.ts[i]) - at.x
      if (dx * dx > bestDistance) continue
      const dy = y.at(points.duration[i]) - at.y
      const d = dx * dx + dy * dy
      if (d < bestDistance) {
        best = i
        bestDistance = d
      }
    }
    return best < 0 ? null : best
  }
  const hovered = cursor && !draft ? nearest(cursor) : null

  const locate = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - box.left, y: e.clientY - box.top, touch: e.pointerType === 'touch' }
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('a')) return
    start.current = locate(e)
    if (e.pointerType !== 'touch') e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const at = locate(e)
    setCursor(at)
    const origin = start.current
    if (!origin || at.touch) return
    if (!draft && Math.hypot(at.x - origin.x, at.y - origin.y) < DRAG_MIN) return
    const clampX = (v: number) => Math.min(right, Math.max(PLOT_LEFT, v))
    const clampY = (v: number) => Math.min(plotBottom, Math.max(top, v))
    const [x0, x1] = [clampX(origin.x), clampX(at.x)].sort((a, b) => a - b)
    const [y0, y1] = [clampY(origin.y), clampY(at.y)].sort((a, b) => a - b)
    setDraft({ x0, x1, y0, y1 })
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const origin = start.current
    start.current = null
    if (draft) {
      setDraft(null)
      if (draft.x1 - draft.x0 < DRAG_MIN || draft.y1 - draft.y0 < DRAG_MIN) return
      onSelectRegion({
        from: Math.round(x.invert(draft.x0)),
        to: Math.round(x.invert(draft.x1)),
        // Dots beyond the axis are drawn at its edge, so dragging to the edge means no limit
        min: draft.y1 >= plotBottom ? undefined : Math.floor(y.invert(draft.y1)),
        max: draft.y0 <= top ? undefined : Math.ceil(y.invert(draft.y0)),
      })
      return
    }
    const hit = origin && nearest(locate(e))
    if (!points || hit == null) return
    const traceId = points.id[hit]
    if (rows) rows.show(traceId)
    else void navigate({ to: '/traces/$traceId', params: { traceId } })
  }

  const rect = draft ?? (region && toRect(region, x.at, y.at))
  const bucketIndex = cursor ? Math.floor((x.invert(cursor.x) - from) / bucketMs) : -1
  const bucket = buckets[bucketIndex]

  return (
    <div
      ref={ref}
      className="relative touch-pan-y overflow-x-clip select-none"
      style={{ height, cursor: hovered !== null ? 'pointer' : 'crosshair' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        start.current = null
        setDraft(null)
      }}
      onPointerLeave={() => setCursor(null)}
    >
      <svg width={width} height={height} aria-hidden className="absolute inset-0 text-xs tabular-nums">
        <ValueAxis values={LATENCY_TICKS} y={y.at} width={width} format={ms} />
        <line x2={width} y1={volumeBottom} y2={volumeBottom} stroke="var(--axis)" />
        <TimeAxis domain={domain} x={x.at} width={width} height={height} />
        {bucket && !draft && (
          <rect
            x={x.at(bucket.ts)}
            y={volumeBottom - VOLUME}
            width={x.at(bucket.ts + bucketMs) - x.at(bucket.ts)}
            height={VOLUME}
            fill="var(--muted)"
          />
        )}
        <VolumeBars
          buckets={buckets}
          complete={complete}
          bucketMs={bucketMs}
          x={x.at}
          bottom={volumeBottom}
        />
      </svg>
      {points && <RequestCloudCanvas points={points} x={x.at} y={y.at} width={width} height={height} />}
      <P95Line
        buckets={buckets}
        complete={complete}
        bucketMs={bucketMs}
        x={x.at}
        y={y.at}
        width={width}
        height={height}
      />
      <DeployMarkers deploys={deploys} x={x.at} width={width} height={volumeBottom} />
      {rect && (
        <div
          className="pointer-events-none absolute border border-primary bg-primary/10"
          style={{ left: rect.x0, top: rect.y0, width: rect.x1 - rect.x0, height: rect.y1 - rect.y0 }}
        />
      )}
      {draft && points && (
        <Tip x={draft.x1} y={draft.y0} width={width}>
          <span className="font-medium">{countIn(points, draft, x.at, y.at)}</span>
        </Tip>
      )}
      {points && hovered !== null && (
        <PointTip points={points} index={hovered} x={x.at} y={y.at} width={width} />
      )}
      {hovered === null && !draft && bucket && cursor && !cursor.touch && (
        <Tip x={cursor.x} y={cursor.y} width={width}>
          <p className="text-muted-foreground">{barTime(bucket.ts, bucket.ts + bucketMs, completeUntil)}</p>
          <p>
            <span className="font-medium">{count(bucket.count, 'request')}</span>
            {bucket.errors > 0 && <span className="text-critical-ink">, {int(bucket.errors)} failed</span>}
          </p>
          {bucket.p95 !== null && (
            <p>
              p95 <span className="font-medium">{ms(bucket.p95)}</span>
            </p>
          )}
        </Tip>
      )}
    </div>
  )
}

type Scale = (v: number) => number

const toRect = (r: Region, x: Scale, y: Scale): Rect => ({
  x0: x(r.from),
  x1: x(r.to),
  y0: y(r.max ?? Number.POSITIVE_INFINITY),
  y1: y(r.min ?? 0),
})

/** How many requests are in an area. Only an estimate when there are more than dots. */
function countIn({ total, ts, duration, standsFor }: Points, r: Rect, x: Scale, y: Scale) {
  let inside = 0
  let all = 0
  for (let i = 0; i < ts.length; i++) {
    const px = x(ts[i])
    const py = y(duration[i])
    all += standsFor[i]
    if (px >= r.x0 && px <= r.x1 && py >= r.y0 && py <= r.y1) inside += standsFor[i]
  }
  if (ts.length === total) return count(inside, 'request')
  // More digits would look like an exact number
  return `About ${count(Number(((inside / all) * total).toPrecision(2)), 'request')}`
}

function VolumeBars({
  buckets,
  complete,
  bucketMs,
  x,
  bottom,
}: {
  buckets: Bucket[]
  complete: number
  bucketMs: number
  x: Scale
  bottom: number
}) {
  const max = niceMax(Math.max(...buckets.map((b) => b.count)))
  const h = (n: number) => (n / max) * VOLUME
  return buckets.map((b, index) => {
    const left = x(b.ts) + 1
    const w = Math.max(1, x(b.ts + bucketMs) - x(b.ts) - 2)
    const failed = b.errors ? Math.max(2, h(b.errors)) : 0
    const ok = h(b.count - b.errors)
    return (
      <g key={b.ts} opacity={index < complete ? 1 : INCOMPLETE_OPACITY}>
        {ok > 0 && <rect x={left} y={bottom - ok} width={w} height={ok} fill="var(--ok)" />}
        {failed > 0 && (
          <rect x={left} y={bottom - ok - 1 - failed} width={w} height={failed} fill="var(--critical)" />
        )}
      </g>
    )
  })
}

type P95LineProps = {
  buckets: Bucket[]
  complete: number
  bucketMs: number
  x: Scale
  y: Scale
  width: number
  height: number
}

function P95Line({ buckets, complete, bucketMs, x, y, width, height }: P95LineProps) {
  const points = buckets.map((b): Point | null =>
    b.p95 === null ? null : [x(b.ts + bucketMs / 2), y(b.p95)],
  )
  const parts = splitLine(points, complete)
  const last = buckets.findLast((b) => b.p95 !== null)
  return (
    <svg width={width} height={height} aria-hidden className="pointer-events-none absolute inset-0 text-xs">
      <g fill="none" strokeLinejoin="bevel" strokeLinecap="square">
        <path d={linePath(points)} stroke="var(--surface)" strokeWidth={5} opacity={0.8} />
        <g stroke="var(--time)" strokeWidth={1.75}>
          <path d={linePath(parts.complete)} />
          <path d={linePath(parts.incomplete)} opacity={INCOMPLETE_OPACITY} />
        </g>
      </g>
      {last && (
        <text
          x={x(last.ts + bucketMs / 2) + 7}
          y={y(last.p95!) + 4}
          fill="var(--foreground)"
          fontWeight={600}
          stroke="var(--surface)"
          strokeWidth={4}
          paintOrder="stroke"
        >
          p95
        </text>
      )}
    </svg>
  )
}

function PointTip({
  points,
  index,
  x,
  y,
  width,
}: {
  points: Points
  index: number
  x: Scale
  y: Scale
  width: number
}) {
  const { data: route } = useQuery({
    ...queries.routeName(useProject().slug, points.routes[points.route[index]]),
    throwOnError: false,
  })
  const [px, py] = [x(points.ts[index]), y(points.duration[index])]
  const failed = points.failed[index]
  return (
    <>
      <span
        className="pointer-events-none absolute size-3.5 -translate-1/2 border-2 border-foreground"
        style={{ left: px, top: py }}
      />
      <Tip x={px} y={py} width={width}>
        <p className="font-mono font-medium">{route ? `${route.method} ${route.path}` : 'Request'}</p>
        <p>
          <span className="font-medium">{ms(points.duration[index])}</span>{' '}
          {failed && <span className="text-critical-ink">failed </span>}
          <span className="text-muted-foreground">on {dateTimeSec(points.ts[index])}</span>
        </p>
      </Tip>
    </>
  )
}
