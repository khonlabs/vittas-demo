import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useSettingsSections } from '~/lib/settings-sections'

export function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[11rem_minmax(0,1fr)]">
      <nav
        aria-label="Settings"
        className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:sticky lg:top-21 lg:mx-0 lg:self-start lg:border-0 lg:px-0"
      >
        <div className="flex gap-6 lg:grid lg:gap-7">
          {useSettingsSections().map(({ title, sections }) => (
            <section key={title} aria-label={title} className="flex lg:block">
              <h2 className="mb-1.5 text-xs font-normal text-muted-foreground max-lg:sr-only">{title}</h2>
              <ul className="flex gap-5 lg:block lg:border-l">
                {sections.map(({ to, label }) => (
                  <li key={to}>
                    <Link
                      to={to}
                      className="relative flex h-10 items-center whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:font-medium data-[status=active]:text-foreground data-[status=active]:before:absolute data-[status=active]:before:bg-primary max-lg:before:inset-x-0 max-lg:before:bottom-0 max-lg:before:h-0.5 lg:h-8 lg:pl-4 lg:before:inset-y-0 lg:before:-left-px lg:before:w-0.5"
                    >
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  )
}
