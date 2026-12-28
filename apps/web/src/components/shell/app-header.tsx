import { Link, useMatches } from '@tanstack/react-router'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { Button } from '~/components/ui/button'
import { Kbd } from '~/components/ui/kbd'
import { SearchIcon } from '~/icons'
import { useProjectIfAny } from '~/lib/scope'
import { useUi } from '~/stores/ui'
import { AccountMenu } from './account-menu'
import { BrandMark } from './brand-mark'
import { CountBadge } from './count-badge'
import { LOCKED } from './nav'
import { ProjectMenu } from './project-menu'
import { ScopeControls } from './scope-controls'
import { useNav } from './use-nav'
import { ViewSwitch } from './view-switch'

/** Pages declare the shared filters they use in the route's staticData, so the header only shows filters that do something. */
declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    scope?: { environment?: boolean; range?: boolean; service?: boolean }
  }
}

/** Where you are and who you are on top. Below that, the pages of the project and what they are filtered by, which stay in reach. */
export function AppHeader({ note }: { note?: ReactNode }) {
  const declared = useMatches({ select: (matches) => matches.at(-1)?.staticData.scope })
  // Nothing to filter without data
  const controls = useProjectIfAny()?.services.length ? declared : undefined
  return (
    <>
      <header className="page-column flex h-13 items-center gap-1">
        <Link
          to="/projects"
          aria-label="All projects"
          title="All projects"
          className="-ml-1.5 grid size-9 shrink-0 place-items-center text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <BrandMark />
        </Link>
        <span aria-hidden className="text-lg text-axis">
          /
        </span>
        <ProjectMenu />
        {note}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <SearchButton />
          <ViewSwitch className="h-8 max-lg:hidden" />
          <AccountMenu />
        </div>
      </header>
      <div
        className={cn(
          'sticky top-0 z-20 border-b bg-background/90 backdrop-blur-md',
          // The bar at the bottom has the pages on small screens
          !controls && 'max-lg:hidden',
        )}
      >
        <div className="page-column flex h-11 items-center gap-4">
          <MainNav />
          {controls && <ScopeControls {...controls} />}
        </div>
      </div>
    </>
  )
}

function SearchButton() {
  const setCommandOpen = useUi((s) => s.setCommandOpen)
  return (
    <Button
      variant="outline"
      aria-label="Search or go to"
      className="h-8 gap-2 text-muted-foreground max-lg:size-9 max-lg:border-transparent max-lg:px-0 lg:w-52 lg:justify-start"
      onClick={() => setCommandOpen(true)}
    >
      <SearchIcon />
      <span className="flex-1 text-left font-normal max-lg:hidden">Search or go to</span>
      <Kbd className="max-lg:hidden">⌘K</Kbd>
    </Button>
  )
}

function MainNav() {
  const nav = useNav()
  return (
    <nav
      aria-label="Main"
      className="-ml-3 h-full min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] max-lg:hidden"
    >
      <ul className="flex h-full">
        {nav.map(({ to, label, disabled, active, count, urgent }) => (
          <li key={to}>
            <Link
              to={to}
              disabled={disabled}
              title={disabled ? LOCKED : undefined}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative flex h-full items-center gap-1.5 px-3 whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:cursor-not-allowed aria-disabled:opacity-60',
                active
                  ? 'font-medium after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-primary'
                  : 'text-muted-foreground not-aria-disabled:hover:text-foreground',
              )}
            >
              {label}
              {count > 0 && <CountBadge count={count} urgent={urgent} />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
