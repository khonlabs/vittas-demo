import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useSettings } from '~/lib/settings-sections'

type SettingsLayoutProps = { of: 'project' | 'organization'; children: ReactNode }

/** The menu only has the settings of one area. The others are somewhere else, so it is always clear who a change is for. */
export function SettingsLayout({ of, children }: SettingsLayoutProps) {
  const { title, sections } = useSettings()[of]
  // Someone who can't change anything here only sees why
  if (sections.length === 0) return children
  return (
    <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[11rem_minmax(0,1fr)]">
      <nav
        aria-label={title}
        className="-mx-4 min-w-0 overflow-x-auto border-b px-4 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:sticky lg:top-21 lg:mx-0 lg:self-start lg:border-0 lg:px-0"
      >
        <h2 aria-hidden className="mb-1.5 text-xs font-normal text-muted-foreground max-lg:hidden">
          {title}
        </h2>
        <ul className="flex w-max gap-5 lg:block lg:w-auto lg:border-l">
          {sections.map(({ to, label }) => (
            <li key={to}>
              <Link
                to={to}
                activeOptions={{ exact: true, includeSearch: false }}
                className="relative flex h-10 items-center whitespace-nowrap text-foreground/75 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:font-medium data-[status=active]:[scroll-initial-target:nearest] data-[status=active]:text-foreground data-[status=active]:before:absolute data-[status=active]:before:bg-primary max-lg:before:inset-x-0 max-lg:before:bottom-0 max-lg:before:h-0.5 lg:h-8 lg:pl-4 lg:before:inset-y-0 lg:before:-left-px lg:before:w-0.5"
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  )
}
