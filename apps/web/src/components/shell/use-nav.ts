import { useQuery } from '@tanstack/react-query'
import { useMatchRoute } from '@tanstack/react-router'
import { useArea, useShownProject } from '~/lib/area'
import { queries } from '~/lib/queries'
import { useCanEdit, useProjectIfAny } from '~/lib/scope'
import { useSettings } from '~/lib/settings-sections'
import { useAdvanced } from '~/lib/view'
import { type NavItem, navOf, ORGANIZATION_NAV, PROJECT_NAV } from './nav'

function useProjectNav() {
  const canEdit = useCanEdit()
  return PROJECT_NAV.filter(({ only }) => !only || canEdit)
}

function useAreaNav(): NavItem[] {
  const area = useArea()
  const project = useProjectNav()
  const { account, server } = useSettings()
  return {
    project,
    organization: ORGANIZATION_NAV,
    account: navOf(account.sections),
    server: navOf(server.sections),
  }[area]
}

/** What the search opens: every page, also the ones that this view leaves out of the menu. */
export function useSearchableNav() {
  const project = useProjectIfAny()
  const projectNav = useProjectNav()
  return project ? [...projectNav, ORGANIZATION_NAV[0]!] : ORGANIZATION_NAV
}

/** The menu items for this page, which one is open, and how many things in each wait for someone. */
export function useNav() {
  const nav = useAreaNav()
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
    nav
      .map((item) => ({
        ...item,
        active:
          !!matchRoute({ to: item.to, fuzzy: !item.exact }) || !!item.also?.some((to) => matchRoute({ to })),
        count: counts[item.to] ?? 0,
        // An open issue is work to do. A firing alert is happening now.
        urgent: item.to === '/alerts',
      }))
      // A link can lead to a page that is not in this menu, and then people still have to see where they are
      .filter((item) => advanced || !item.advanced || item.active)
  )
}
