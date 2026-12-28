import anuphan from '@fontsource-variable/anuphan/files/anuphan-latin-wght-normal.woff2?url'
import jetBrainsMono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url'
import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useRouter } from '@tanstack/react-router'
import { type ReactNode, useEffect } from 'react'
import touchIcon from '~/assets/apple-touch-icon.png?no-inline'
import faviconPng from '~/assets/favicon.png?no-inline'
import favicon from '~/assets/favicon.svg?no-inline'
import { NotFound, PageError } from '~/components/states'
import { Toaster } from '~/components/ui/sonner'
import { TooltipProvider } from '~/components/ui/tooltip'
import { themeScript, useThemeSync } from '~/hooks/use-theme-sync'
import { focusHeading } from '~/lib/focus'
import { timeZoneScript } from '~/lib/time-zone'
import { ViewProvider } from '~/lib/view'
import css from '~/styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Vittas' },
      {
        name: 'description',
        content: 'Backend observability that understands the framework you use',
      },
    ],
    links: [
      { rel: 'stylesheet', href: css },
      // Text has another width in the font of the system, so the page would jump when these arrive after it
      ...[jetBrainsMono, anuphan].map((href) => ({
        rel: 'preload',
        as: 'font' as const,
        type: 'font/woff2',
        crossOrigin: 'anonymous' as const,
        href,
      })),
      // For browsers that can't show an SVG here
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: faviconPng },
      { rel: 'icon', type: 'image/svg+xml', href: favicon },
      { rel: 'apple-touch-icon', href: touchIcon },
    ],
    scripts: [{ children: timeZoneScript }, { children: themeScript }],
  }),
  shellComponent: Document,
  component: Root,
  notFoundComponent: NotFound,
  errorComponent: PageError,
})

/** Moves focus to the heading on a page change, so screen readers read the new title and Tab starts at the content. */
function useFocusHeading() {
  const router = useRouter()
  useEffect(
    () =>
      router.subscribe('onRendered', ({ pathChanged, fromLocation }) => {
        if (fromLocation && pathChanged) focusHeading()
      }),
    [router],
  )
}

function Root() {
  useThemeSync()
  useFocusHeading()
  return (
    <ViewProvider>
      <TooltipProvider>
        <Outlet />
        <Toaster position="bottom-right" containerAriaLabel="Notifications" />
      </TooltipProvider>
    </ViewProvider>
  )
}

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
