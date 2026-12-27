import { Dialog } from '@base-ui/react/dialog'
import { createLink, useLocation, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import { ChevronLeftIcon } from '~/icons'
import { useInPanel } from '~/lib/in-panel'
import { useIsShared } from '~/lib/shared-view'

const TextAnchor = ({ className, children, ...props }: ComponentProps<'a'>) => (
  <a
    {...props}
    className={cn(
      'font-medium text-link underline decoration-link/40 underline-offset-4 transition-colors hover:decoration-current focus-visible:decoration-current',
      className,
    )}
  >
    {children}
  </a>
)

/** A link inside text, whose words still say something when it can't be opened. It checks the types of to, params and search like a normal Link. */
export const TextLink = createLink(({ className, children, ...props }: ComponentProps<'a'>) =>
  useIsShared() ? (
    <span className={cn('font-medium', className)}>{children}</span>
  ) : (
    <TextAnchor className={className} {...props}>
      {children}
    </TextAnchor>
  ),
)

/** A link that is only there to go somewhere else. People with a public link can't go there, so they don't see it. */
export const ActionLink = createLink((props: ComponentProps<'a'>) =>
  useIsShared() ? null : <TextAnchor {...props} />,
)

/** Leads to the list. Coming from the panel of a list, it goes back to that one, with its filters, its rows and the panel. */
export const BackLink = createLink(({ className, children, ...props }: ComponentProps<'a'>) => {
  const { history } = useRouter()
  const fromPanel = useLocation({ select: ({ state }) => state.fromPanel })
  const back = {
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      history.back()
    },
  }
  const inPanel = useInPanel()
  if (useIsShared() || inPanel) return null
  return (
    <a
      {...props}
      {...(fromPanel && back)}
      className={cn(
        'group/back -ml-1 mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground',
        className,
      )}
    >
      <ChevronLeftIcon className="transition-transform group-hover/back:-translate-x-0.5" />
      {children}
    </a>
  )
})

/** What a page is about. In a panel it is smaller, and names the panel for screen readers. */
export function PageTitle({ children }: { children: ReactNode }) {
  const inPanel = useInPanel()
  const title = (
    <h1
      tabIndex={-1}
      className={cn(
        inPanel ? 'text-lg' : 'text-2xl',
        // After the size, which would bring its own line height
        'leading-tight font-semibold tracking-tight break-words outline-none',
      )}
    >
      {children}
    </h1>
  )
  return inPanel ? <Dialog.Title render={title} /> : title
}

type PageHeaderProps = {
  title: ReactNode
  note?: ReactNode
  /** Leads to the list that this page is a part of. */
  back?: ReactNode
  actions?: ReactNode
}

export function PageHeader({ title, note, back, actions }: PageHeaderProps) {
  return (
    <header className={useInPanel() ? 'mb-section' : 'mb-10'}>
      {back}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageTitle>{title}</PageTitle>
          {note && <div className="mt-2 max-w-[80ch] text-pretty text-muted-foreground">{note}</div>}
        </div>
        {actions && <div className="flex items-center gap-2 max-sm:w-full sm:shrink-0">{actions}</div>}
      </div>
    </header>
  )
}

type FocusPageProps = {
  className?: string
  /** Hangs under the middle, so opening it doesn't move what is above. */
  below?: ReactNode
  children: ReactNode
}

/** One thing to do, in the middle of the height. Phones keep it at the top, where the keyboard doesn't cover it. */
export const FocusPage = ({ className, below, children }: FocusPageProps) => (
  <div className={cn('mx-auto flex w-full max-w-sm grow flex-col sm:before:flex-1', className)}>
    <div>{children}</div>
    <div className="flex-1">{below}</div>
  </div>
)

type SectionProps = Omit<ComponentProps<'section'>, 'title'> & {
  title: ReactNode
  note?: ReactNode
  actions?: ReactNode
}

/** Its title runs on as a line to the edge of the page, so a glance down the page finds every section. */
export function Section({ title, note, actions, className, children, ...props }: SectionProps) {
  return (
    <section className={cn('min-w-0', className)} {...props}>
      <header className="mb-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="min-w-0 text-base leading-snug font-semibold">{title}</h2>
          <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
          {actions}
        </div>
        {note && <p className="mt-1 max-w-[80ch] text-pretty text-muted-foreground">{note}</p>}
      </header>
      {children}
    </section>
  )
}

/** The surface of one thing that stands on its own, such as an explanation or a side panel. Lists, tables and charts need none. */
export function Panel({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('surface-card overflow-hidden border', className)} {...props} />
}

/** Rows of the same kind between thin lines. Each one is a `list-row`. Right below the title of a section, the line of the title is the first one. */
export function List({ className, ...props }: ComponentProps<'ul'>) {
  return <ul className={cn('divide-y border-y [section>header+&]:border-t-0', className)} {...props} />
}
