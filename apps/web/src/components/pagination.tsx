import { Button } from '~/components/ui/button'
import { int } from '~/lib/format'

type PaginationProps = { total: number; page: number; pageSize: number; onChange: (page: number) => void }

/** For a list that is too long for one page. Shows nothing when everything fits. */
export function Pagination({ total, page, pageSize, onChange }: PaginationProps) {
  if (total <= pageSize) return null
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-4 tabular-nums">
      <span className="text-xs text-muted-foreground">
        {int((page - 1) * pageSize + 1)}–{int(Math.min(total, page * pageSize))} of {int(total)}
      </span>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="lg"
          focusableWhenDisabled
          disabled={page === 1}
          onClick={() => onChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="lg"
          focusableWhenDisabled
          disabled={page * pageSize >= total}
          onClick={() => onChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  )
}
