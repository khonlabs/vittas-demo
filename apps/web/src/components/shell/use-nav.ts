import { useQuery } from '@tanstack/react-query'
import { useMatches, useMatchRoute } from '@tanstack/react-router'
import { queries } from '~/lib/queries'
import { useProjectIfAny } from '~/lib/scope'
import { useAdvanced } from '~/lib/view'
import { navFor } from './nav'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Pages about every project of the organization. The menu then leaves the current project out. */
    wholeOrganization?: boolean
  }
}

/** The project this page is about, if it is about one. */
export function useShownProject() {
  const project = useProjectIfAny()
  const wholeOrganization = useMatches({
    select: (matches) => matches.at(-1)?.staticData.wholeOrganization ?? false,
  })
  return wholeOrganization ? undefined : project
}

/** The menu items for this page, which one is open, and how many things in each wait for someone. */
export function useNav() {
  const project = useShownProject()
  const advanced = useAdvanced()
  const matchRoute = useMatchRoute()
  const options = { enabled: project !== undefined, throwOnError: false }
  const slug = project?.slug ?? ''
  const issues = useQuery({ ...queries.issues(slug), ...options })
  const alerts = useQuery({ ...queries.firingAlerts(slug), ...options })
  const counts: Partial<Record<string, number>> = {
    '/issues': issues.data?.filter(({ status }) => status === 'open').length,
    '/alerts': alerts.data?.count,
  }
  return (
    navFor(project)
      .map((item) => ({
        ...item,
        active:
          !!matchRoute({ to: item.to, fuzzy: item.to !== '/' }) ||
          !!item.also?.some((to) => matchRoute({ to })) ||
          (item.to === '/settings/organization' && !!matchRoute({ to: '/settings', fuzzy: true })),
        count: counts[item.to] ?? 0,
        // An open issue is work to do. A firing alert is happening now.
        urgent: item.to === '/alerts',
      }))
      // A link can lead to a page that is not in this menu, and then people still have to see where they are
      .filter((item) => advanced || !item.advanced || item.active)
  )
}
