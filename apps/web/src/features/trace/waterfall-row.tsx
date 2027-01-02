import { cn } from 'cn'
import { LayerIcon } from '~/components/layers'
import { ChevronRightIcon, IssueIcon } from '~/icons'
import { ms } from '~/lib/format'
import { sliceOf } from '~/lib/layers'
import type { Row } from '~/lib/span-tree'
import { useAdvanced } from '~/lib/view'

/** On narrow screens the name goes above the time bar, so both get the full width. */
export const ROW_GRID =
  'grid grid-cols-[minmax(0,1fr)_5.5rem] sm:grid-cols-[minmax(0,46%)_minmax(0,1fr)_5.5rem]'

/** The span this row is about. A group of repeated queries uses its first one. */
export const spanOf = (row: Row) => (row.kind === 'span' ? row.span : row.spans[0])

type WaterfallRowProps = {
  row: Row
  id: string
  /** The place among all rows, from 0. */
  index: number
  count: number
  /** When the answer of a stream began. Undefined for every other request. */
  answeredAt?: number
  plain: boolean
  open: boolean
  selected: boolean
  dimmed: boolean
  /** The service name, shown only on the first row of each service. */
  service?: string
}

/** Knows nothing about the zoom or the handlers, so moving through a long trace leaves most rows alone. */
export function WaterfallRow(props: WaterfallRowProps) {
  const { row, id, index, count, answeredAt, plain, open, selected, dimmed, service } = props
  const span = spanOf(row)
  const slice = sliceOf(span.layer, useAdvanced())
  const repeat = row.kind === 'repeat'
  const expandable = repeat || row.hasChildren
  const start = repeat ? row.start : span.start
  const end = repeat ? row.end : span.start + span.duration
  const threw = !repeat && !!span.error
  const label = [
    span.name,
    repeat && `repeated ${row.spans.length} times`,
    ms(end - start),
    !plain && slice.label,
    span.service,
    threw && 'error thrown here',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={expandable ? open : undefined}
      aria-selected={selected}
      aria-posinset={index + 1}
      aria-setsize={count}
      aria-label={label}
      data-row={row.key}
      style={{ transform: `translateY(calc(var(--row) * ${index}))` }}
      className={cn(
        ROW_GRID,
        'absolute inset-x-0 top-0 h-(--row) cursor-pointer overflow-hidden outline-none select-none',
        selected ? 'bg-accent shadow-[inset_2px_0_var(--foreground)]' : 'hover:bg-muted/70',
        dimmed && 'opacity-30',
      )}
    >
      <div className="flex h-[34px] min-w-0 items-center pl-1 max-sm:h-7">
        {Array.from({ length: row.depth }, (_, i) => (
          <span key={i} aria-hidden className="h-full w-(--indent) shrink-0 border-l border-border" />
        ))}
        {expandable ? (
          <span
            data-toggle
            aria-hidden
            className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          >
            <ChevronRightIcon
              className={cn('size-3.5 transition-transform duration-200', open && 'rotate-90')}
            />
          </span>
        ) : (
          <span className="w-6 shrink-0" />
        )}
        {!plain && <LayerIcon layer={span.layer} className="mr-2 text-muted-foreground" />}
        <span title={span.name} className="truncate font-mono text-xs">
          {span.name}
        </span>
        {repeat && (
          <span className="ml-2 shrink-0 bg-warn-soft px-2 text-xs leading-5 font-medium text-warn-ink">
            ×{row.spans.length}
          </span>
        )}
        {threw && <IssueIcon className="ml-1.5 text-critical-ink" />}
        <span className="ml-auto shrink-0 px-2 text-xs text-muted-foreground max-sm:hidden">
          {/* The icon already tells the layer, so a step that enters a service has room for its own name, and so do all in a panel */}
          {service || (!plain && <span className="@max-2xl:hidden">{slice.label}</span>)}
        </span>
      </div>
      <div className="relative overflow-hidden max-sm:col-span-2 max-sm:row-start-2 max-sm:mx-2 max-sm:mb-1.5 max-sm:h-3.5">
        <Bar
          fill={plain ? 'var(--bar)' : slice.fill}
          start={start}
          end={end}
          pieces={repeat ? row.spans : undefined}
          // Spans with children are hollow bars. The real work is in the innermost spans.
          hollow={!repeat && row.hasChildren && open}
          threw={threw}
        />
        {/* The caller waited for what is to the left of it */}
        {answeredAt !== undefined && (
          <span
            className="absolute inset-y-0 border-l border-dashed border-foreground"
            style={{ left: placeOf(answeredAt) }}
          />
        )}
      </div>
      <span className="self-center pr-2 text-right text-xs whitespace-nowrap tabular-nums">
        {ms(end - start)}
      </span>
    </div>
  )
}

type BarProps = {
  fill: string
  start: number
  end: number
  pieces?: { id: string; start: number; duration: number }[]
  hollow: boolean
  threw: boolean
}

/** `--from` and `--span` are the visible part of the request, set once on the whole tree. */
const placeOf = (at: number) => `calc((${at} - var(--from)) / var(--span) * 100%)`

const place = (start: number, end: number) => ({
  left: placeOf(start),
  width: `calc(${end - start} / var(--span) * 100%)`,
})

function Bar({ fill, start, end, pieces, hollow, threw }: BarProps) {
  const outline = threw ? '2px var(--critical)' : hollow && '1px var(--dot)'
  const style = {
    background: hollow ? 'var(--muted)' : fill,
    boxShadow: outline ? `inset 0 0 0 ${outline}` : undefined,
  }
  const shape = 'absolute top-1/2 h-3.5 min-w-[3px] -translate-y-1/2'
  if (pieces)
    return pieces.map((p) => (
      <span
        key={p.id}
        className={cn(shape, 'border-r border-background')}
        style={{ ...style, ...place(p.start, p.start + p.duration) }}
      />
    ))
  return <span className={shape} style={{ ...style, ...place(start, end) }} />
}
