import type { LayerTimes } from '@vittas/contracts'
import { cn } from 'cn'
import { SliceSwatch } from '~/components/layers'
import { Section } from '~/components/page'
import { ms, percent } from '~/lib/format'
import { presentSlices, totalOf } from '~/lib/layers'
import { useAdvanced } from '~/lib/view'

type LayerBreakdownProps = {
  layers: LayerTimes
  /** What to know about these times. */
  note: string | false
  /** There is no layer data in the view without an adapter. */
  active: boolean
  /** The id of a slice. */
  focus?: string
  onFocus: (id: string | undefined) => void
}

/** The request's time by layer. Click a layer to highlight its steps in the timeline. */
export function LayerBreakdown({ layers, note, active, focus, onFocus }: LayerBreakdownProps) {
  const total = totalOf(layers)
  const parts = presentSlices(layers, useAdvanced())
  const toggle = (id: string) => onFocus(focus === id ? undefined : id)
  return (
    <Section
      aria-label="Where the time goes"
      className="mb-section"
      title="Where the time goes"
      note={[note, active ? 'Click a part to highlight its steps.' : 'This comes from the framework adapter.']
        .filter(Boolean)
        .join(' ')}
    >
      <div aria-hidden className={cn('flex h-7 overflow-hidden', active && 'gap-0.5')}>
        {parts.map(({ slice, time }) => (
          // The legend below has the same buttons with names, so this bar is hidden from screen readers
          // eslint-disable-next-line jsx-a11y/control-has-associated-label
          <button
            key={slice.id}
            type="button"
            tabIndex={-1}
            disabled={!active}
            title={active ? slice.hint : undefined}
            onClick={() => toggle(slice.id)}
            className={cn('min-w-0.5', focus && focus !== slice.id && 'opacity-25')}
            style={{ background: active ? slice.fill : 'var(--bar)', flex: `${(time / total) * 100} 0 0` }}
          />
        ))}
      </div>
      <div className="mt-2 grid *:[grid-area:1/1]">
        {!active && <p className="self-center text-xs">No layer data, only the total of {ms(total)}</p>}
        {/* Hidden but still takes up space, so the content below stays put when the view changes */}
        <ul className={cn('-ml-3 flex flex-wrap gap-x-1', !active && 'invisible')}>
          {parts.map(({ slice, time }) => (
            <li key={slice.id}>
              <button
                type="button"
                aria-pressed={focus === slice.id}
                title={slice.hint}
                onClick={() => toggle(slice.id)}
                className="flex h-9 items-center gap-1.5 px-3 text-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent"
              >
                <SliceSwatch slice={slice} />
                <slice.Icon className="size-3.5" />
                <span className="font-mono">{slice.label}</span>
                <span className="font-medium tabular-nums">{ms(time)}</span>
                <span className="text-muted-foreground tabular-nums">{percent(time / total)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  )
}
