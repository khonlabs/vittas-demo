import type { Layer, Span } from '@vittas/contracts'
import { cn } from 'cn'
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { Section } from '~/components/page'
import { Button } from '~/components/ui/button'
import { Kbd } from '~/components/ui/kbd'
import { useVisibleRows } from '~/hooks/use-visible-rows'
import { useWidth } from '~/hooks/use-width'
import { FitIcon, MinusIcon, PlusIcon } from '~/icons'
import { ms } from '~/lib/format'
import type { Domain } from '~/lib/scale'
import { niceStep } from '~/lib/scale'
import { allRows, closestRow, isOpen, type Row, toRows } from '~/lib/span-tree'
import { useAdvanced } from '~/lib/view'
import { Minimap } from './minimap'
import { isZoomed, panWindow, windowOf, zoomWindow } from './time-window'
import { ROW_GRID, spanOf, WaterfallRow } from './waterfall-row'

/** Beyond this depth the indent shrinks, so step names keep enough room to be read. */
const DEEP = 6

type WaterfallProps = {
  spans: Span[]
  /** How long the timeline is, up to the end of the last step. */
  total: number
  /** When the answer of a stream began. Undefined for every other request. */
  answeredAt?: number
  plain: boolean
  /** The row's key in span-tree. */
  selectedKey: string
  /** The steps of all other layers fade. */
  focusLayers?: Layer[]
  /** Brings the selected step onto the screen when the timeline appears. */
  scrollsToSelected?: boolean
  note: string
  actions: ReactNode
  /** Moves to a step with the keyboard. */
  onSelect: (key: string) => void
  /** Clicks a step to see its details. */
  onInspect: (key: string) => void
}

export function Waterfall({
  spans,
  total,
  answeredAt,
  plain,
  selectedKey,
  focusLayers,
  scrollsToSelected = false,
  note,
  actions,
  onSelect,
  onInspect,
}: WaterfallProps) {
  const treeId = useId()
  const treeRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  // Without the controls there is no way to see that part of the request is out of view, so Normal can't zoom
  const advanced = useAdvanced()
  const [zoom, setView] = useState<Domain>([0, total])
  const view: Domain = advanced ? zoom : [0, total]
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const rows = toRows(spans, toggled)
  const all = allRows(spans)
  const deep = all.some((row) => row.depth > DEEP)
  const selected = closestRow(selectedKey, all, rows)
  const current = rows.indexOf(selected)
  const visible = useVisibleRows(rowsRef, rows.length)

  const toggle = (key: string) => {
    const next = new Set(toggled)
    if (!next.delete(key)) next.add(key)
    setToggled(next)
    // The selected row may have just been folded away, so the details follow the row that is still visible
    onSelect(closestRow(selectedKey, all, toRows(spans, next)).key)
  }
  const zoomTo = (row: Row) => {
    const span = spanOf(row)
    const end = row.kind === 'repeat' ? row.end : span.start + span.duration
    setView(windowOf(span.start, end - span.start, total))
  }
  const rowId = (row: Row) => `${treeId}-${row.key}`
  const rowOf = (e: MouseEvent) => {
    const key = (e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row
    return rows.find((row) => row.key === key)
  }
  const moveTo = (index: number) => {
    const row = rows[index]
    if (!row) return
    onSelect(row.key)
    // The selected row is always rendered, but a far one only after this event
    requestAnimationFrame(() => document.getElementById(rowId(row))?.scrollIntoView({ block: 'nearest' }))
  }

  const zoomed = isZoomed(view, total)
  const onKeyDown = (e: KeyboardEvent) => {
    const row = selected
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const expandable = row.kind === 'repeat' || row.hasChildren
    const open = isOpen(row, toggled)
    const toParent = () => moveTo(rows.findIndex((r) => r.key === row.parent))
    const actionsByKey: Record<string, () => void> = {
      ArrowDown: () => moveTo(current + 1),
      ArrowUp: () => moveTo(current - 1),
      Home: () => moveTo(0),
      End: () => moveTo(rows.length - 1),
      ArrowRight: () => (expandable && !open ? toggle(row.key) : expandable && moveTo(current + 1)),
      ArrowLeft: () => (expandable && open ? toggle(row.key) : toParent()),
      Enter: () => (advanced ? zoomTo(row) : onInspect(row.key)),
      ' ': () => onInspect(row.key),
      ...(zoomed && { Escape: () => setView([0, total]) }),
    }
    const action = actionsByKey[e.key]
    if (!action) return
    e.preventDefault()
    // Or the first Escape would also close the panel around the timeline
    e.stopPropagation()
    action()
  }

  useEffect(() => {
    if (!scrollsToSelected) return
    treeRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
  }, [scrollsToSelected])

  // Needs a non-passive listener to keep the page itself from zooming or scrolling
  useEffect(() => {
    const tree = treeRef.current
    if (!tree || !advanced) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const track = tree.querySelector('[data-track]')!.getBoundingClientRect()
        const anchor = Math.min(1, Math.max(0, (e.clientX - track.left) / track.width))
        setView((v) => zoomWindow(v, Math.exp(e.deltaY * 0.008), total, anchor))
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault()
        setView((v) => panWindow(v, e.deltaX * 0.0015, total))
      }
    }
    tree.addEventListener('wheel', onWheel, { passive: false })
    return () => tree.removeEventListener('wheel', onWheel)
  }, [total, advanced])

  return (
    <Section
      aria-label="Timeline"
      title="Timeline"
      note={answeredAt === undefined ? note : `${note} The dashed line is where the answer began.`}
      actions={actions}
    >
      {advanced && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Minimap spans={spans} total={total} plain={plain} view={view} onChange={setView} />
          </div>
          <div className="flex max-sm:hidden">
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label="Zoom out"
              focusableWhenDisabled
              disabled={!zoomed}
              onClick={() => setView(zoomWindow(view, 2, total))}
            >
              <MinusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label="Zoom in"
              onClick={() => setView(zoomWindow(view, 0.5, total))}
            >
              <PlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label="Show the whole request"
              focusableWhenDisabled
              disabled={!zoomed}
              onClick={() => setView([0, total])}
            >
              <FitIcon />
            </Button>
          </div>
        </div>
      )}
      <div
        ref={treeRef}
        role="tree"
        aria-label="Steps of the request"
        aria-activedescendant={rowId(selected)}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={(e) => {
          const row = rowOf(e)
          if (row && (e.target as Element).closest('[data-toggle]')) toggle(row.key)
          else if (row) onInspect(row.key)
        }}
        onDoubleClick={(e) => {
          const row = rowOf(e)
          if (row && advanced) zoomTo(row)
        }}
        style={{ '--from': view[0], '--span': view[1] - view[0] } as CSSProperties}
        className={cn(
          'mt-3 outline-none [--indent:0.5rem] [--row:48px] sm:[--row:34px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background',
          !deep && 'sm:[--indent:0.875rem]',
        )}
      >
        <Ruler domain={view} />
        <div
          ref={rowsRef}
          role="presentation"
          className="relative"
          style={{ height: `calc(var(--row) * ${rows.length})` }}
        >
          {rows.map((row, i) => {
            if (i !== current && (i < visible.from || i >= visible.to)) return null
            const { service, layer } = spanOf(row)
            return (
              <WaterfallRow
                key={row.key}
                id={rowId(row)}
                row={row}
                index={i}
                count={rows.length}
                answeredAt={answeredAt}
                plain={plain}
                open={isOpen(row, toggled)}
                selected={i === current}
                dimmed={!!focusLayers && !focusLayers.includes(layer)}
                service={i === 0 || spanOf(rows[i - 1]).service !== service ? service : undefined}
              />
            )
          })}
        </div>
      </div>
      {advanced && (
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground pointer-coarse:hidden">
          <span>
            <Kbd>↑</Kbd> <Kbd>↓</Kbd> Move
          </span>
          <span>
            <Kbd>←</Kbd> <Kbd>→</Kbd> Fold or unfold
          </span>
          <span>
            <Kbd>↵</Kbd> or double-click to zoom
          </span>
          <span>
            <Kbd>esc</Kbd> Whole request
          </span>
        </p>
      )}
    </Section>
  )
}

/** The minimum gap between time labels, in pixels. */
const TICK_GAP = 80

function Ruler({ domain: [from, to] }: { domain: Domain }) {
  const [ref, width] = useWidth<HTMLDivElement>(360)
  const step = niceStep((to - from) / Math.max(1, Math.floor(width / TICK_GAP)))
  const ticks: number[] = []
  for (let t = Math.ceil(from / step) * step; t < to - step * 0.3; t += step) ticks.push(t)
  // Close together, times need more digits than elsewhere or neighbors read the same
  const digits = Math.max(0, -Math.floor(Math.log10(step)))
  const label = (t: number) => (step < 10 ? `${t.toFixed(digits)} ms` : ms(t))
  return (
    <div aria-hidden className={`${ROW_GRID} h-7 text-xs text-muted-foreground tabular-nums`}>
      <span className="self-center pl-2 max-sm:hidden">Step</span>
      <div ref={ref} data-track className="relative overflow-hidden max-sm:col-span-2">
        {ticks.map((t) => (
          <span
            key={t}
            className="absolute inset-y-0 flex items-center border-l pl-1.5 whitespace-nowrap"
            style={{ left: `${((t - from) / (to - from)) * 100}%` }}
          >
            {t === 0 ? '0' : label(t)}
          </span>
        ))}
      </div>
      <span className="self-center pr-2 text-right max-sm:hidden">Time</span>
    </div>
  )
}
