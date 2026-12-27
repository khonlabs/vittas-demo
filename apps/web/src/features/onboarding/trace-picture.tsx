import { cn } from 'cn'

type Step = {
  name: string
  depth: number
  /** Where it runs, in percent of the whole request */
  from: number
  to: number
  /** What it ended with. Only the step that broke has one in red. */
  result?: string
  broke?: boolean
}

/** A request from the sample store that fails. */
const STEPS: Step[] = [
  { name: 'POST /orders', depth: 0, from: 0, to: 100, result: '500' },
  { name: 'auth guard', depth: 1, from: 0, to: 7 },
  { name: 'OrdersService.create', depth: 1, from: 7, to: 100 },
  { name: 'SELECT products', depth: 2, from: 11, to: 44 },
  { name: 'PricingService.quote', depth: 2, from: 47, to: 96 },
  { name: 'SELECT coupons', depth: 3, from: 50, to: 74 },
  { name: 'applyCoupon', depth: 3, from: 77, to: 94, result: 'TypeError', broke: true },
]

/** What a trace says at a glance: every step of one request, and the one that broke. It only decorates. */
export const TracePicture = () => (
  <ol aria-hidden className="mt-12 max-w-xl border-y text-xs">
    {STEPS.map(({ name, depth, from, to, result, broke }) => (
      <li
        key={name}
        className={cn(
          'grid h-9 grid-cols-[13rem_minmax(0,1fr)_5rem] items-center gap-3 border-b last:border-b-0',
          broke && 'text-critical-ink',
        )}
      >
        <span className="truncate" style={{ paddingLeft: `${depth}rem` }}>
          {name}
        </span>
        <span className="relative h-2">
          <span
            className={cn('absolute inset-y-0', broke ? 'bg-critical' : 'bg-axis')}
            style={{ left: `${from}%`, right: `${100 - to}%` }}
          />
        </span>
        <span className="text-right">{result}</span>
      </li>
    ))}
  </ol>
)
