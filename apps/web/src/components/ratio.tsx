import { percent } from '~/lib/format'

/** A part of a whole, as a bar and a number, for tables. A phone has room for the number only. */
export const Ratio = ({ ratio }: { ratio: number }) => (
  <span className="inline-flex w-full max-w-48 items-center justify-end gap-3">
    <span className="h-1.5 min-w-8 flex-1 bg-accent max-md:hidden" aria-hidden>
      <span className="block h-full bg-primary" style={{ width: `${ratio * 100}%` }} />
    </span>
    <span className="w-11 text-right">{percent(ratio)}</span>
  </span>
)
