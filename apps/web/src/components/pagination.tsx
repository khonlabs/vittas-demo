import { type ReactNode, useRef } from 'react'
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
  /** The list itself */
  children: ReactNode
}

/** A list that is too long for one page, with the way to the others below it. Another page is read from its first row. */
export function Pagination<Address>({
  total,
  start,
  shown,
  previous,
  next,
  onChange,
  children,
}: PaginationProps<Address>) {
  const list = useRef<HTMLDivElement>(null)
  const open = (page: Address) => {
    onChange(page)
    list.current?.scrollIntoView()
  }
  return (
    <div ref={list} className="scroll-mt-20">
      {children}
      {(previous !== null || next !== null) && (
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
              onClick={() => previous !== null && open(previous)}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="lg"
              focusableWhenDisabled
              disabled={next === null}
              onClick={() => next !== null && open(next)}
            >
              Next
            </Button>
          </div>
        </nav>
      )}
    </div>
  )
}
