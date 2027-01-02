import { Button } from '~/components/ui/button'
import { int } from '~/lib/format'

type PaginationProps<Address> = {
  total: number
  /** How many come before this page, and how many it has */
  start: number
  shown: number
  /** Null where the list begins and ends */
  previous: Address | null
  next: Address | null
  onChange: (page: Address) => void
}

/** For a list that is too long for one page. Shows nothing when everything fits. */
export function Pagination<Address>({
  total,
  start,
  shown,
  previous,
  next,
  onChange,
}: PaginationProps<Address>) {
  if (previous === null && next === null) return null
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-4 tabular-nums">
      <span className="text-xs text-muted-foreground">
        {int(start + 1)}–{int(start + shown)} of {int(total)}
      </span>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="lg"
          focusableWhenDisabled
          disabled={previous === null}
          onClick={() => previous !== null && onChange(previous)}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="lg"
          focusableWhenDisabled
          disabled={next === null}
          onClick={() => next !== null && onChange(next)}
        >
          Next
        </Button>
      </div>
    </nav>
  )
}
