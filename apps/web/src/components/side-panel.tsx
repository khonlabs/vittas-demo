import { createLink, useNavigate, useSearch } from '@tanstack/react-router'
import { isLive } from '@vittas/core/time-range'
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type ReactNode,
  use,
  useRef,
  useState,
} from 'react'
import { buttonVariants } from '~/components/ui/button'
import { Sheet, SheetContent } from '~/components/ui/sheet'
import { ExpandIcon } from '~/icons'
import { InPanel } from '~/lib/in-panel'
import { useScope } from '~/lib/scope'

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The page was opened from a panel, so the entry before it is the list with that panel. */
    fromPanel?: boolean
  }
}

/** The panel of a page is in its URL, so it can be shared. The Back button closes it, however many rows were opened. */
export function usePanel() {
  const navigate = useNavigate()
  const { open, step } = useSearch({ strict: false })
  const set = (next: { open?: string; step?: string }) =>
    void navigate({
      to: '.',
      search: (prev) => ({ ...prev, step: undefined, ...next }),
      replace: open !== undefined,
      resetScroll: false,
    })
  return {
    open,
    step,
    /** `step` is the one to show first in a request. */
    show: (id: string, step?: string) => set({ open: id, step }),
    close: () => set({ open: undefined }),
  }
}

type SidePanelProps<Item> = {
  /** Missing while the panel is closed. */
  item?: Item
  onClose: () => void
  children: (item: Item) => ReactNode
}

/** Details next to where they were opened. The page stays usable, so the next ones are one click away. */
export function SidePanel<Item>({ item, onClose, children }: SidePanelProps<Item>) {
  // Keeps its content while it slides out
  const [last, setLast] = useState(item)
  if (item !== undefined && item !== last) setLast(item)
  const panel = useRef<HTMLDivElement>(null)
  return (
    <Sheet
      open={item !== undefined}
      onOpenChange={(open) => !open && onClose()}
      modal={false}
      disablePointerDismissal
    >
      <SheetContent
        ref={panel}
        overlay={false}
        initialFocus={panel}
        // What opens inside the panel stays inside it, see `Drawer` in the timeline
        className="gap-0 outline-none contain-layout [--section:2rem] [--surface:var(--popover)] data-[side=right]:w-full data-[side=right]:sm:max-w-(--side-panel)"
      >
        <InPanel value={panel}>{last !== undefined && children(last)}</InPanel>
      </SheetContent>
    </Sheet>
  )
}

type Rows = Pick<ReturnType<typeof usePanel>, 'open' | 'show'>

/** Missing where a row leads to its page. */
const RowsOfPanel = createContext<Rows | null>(null)

export const useRowsOfPanel = () => use(RowsOfPanel)

/**
 * Props for the link of a row. On a page with a panel, a click opens the row there. The link still leads to the whole page,
 * so a click for a new tab opens that, and pointing at the row already loads it.
 */
export function useRowLink() {
  const rows = useRowsOfPanel()
  return (id: string, step?: string) =>
    rows && {
      'aria-current': rows.open === id ? ('true' as const) : undefined,
      onClick: (event: MouseEvent) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        rows.show(id, step)
      },
    }
}

type ListWithPanelProps = {
  /** What a row is, such as "Request". */
  kind: string
  /** A `FullPageLink` to the page of this row. */
  page: (id: string) => ReactNode
  /** Everything about this row. */
  details: (id: string) => ReactNode
  children: ReactNode
}

/** A page whose rows open next to it, so going from one to the next never loses the place in the list. */
export function ListWithPanel({ kind, page, details, children }: ListWithPanelProps) {
  const { open, show, close } = usePanel()
  return (
    <>
      <RowsOfPanel value={{ open, show }}>{children}</RowsOfPanel>
      <SidePanel item={open} onClose={close}>
        {(id) => (
          <>
            <div className="flex h-13 shrink-0 items-center justify-between border-b pr-14 pl-5">
              <p className="text-muted-foreground">{kind}</p>
              {page(id)}
            </div>
            {/* The next row starts at its top, and with its own selection */}
            <div key={id} className="flex-1 overflow-y-auto p-5 text-sm leading-relaxed">
              {details(id)}
            </div>
          </>
        )}
      </SidePanel>
    </>
  )
}

/** Opens what the panel shows as a page of its own. */
export const FullPageLink = createLink((props: ComponentProps<'a'>) => (
  <a {...props} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
    <ExpandIcon /> Open full page
  </a>
))

/** Says why a live list stands still. It goes below the list, so it moves no row. */
export function PausedNote() {
  const { open } = usePanel()
  const { range } = useScope()
  if (open === undefined || !isLive(range)) return null
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      The list is paused. It goes on when you close the panel.
    </p>
  )
}
