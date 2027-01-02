import { useQuery } from '@tanstack/react-query'
import { useLocation, useMatchRoute } from '@tanstack/react-router'
import { usePanel } from '~/components/side-panel'
import { useArea, useShownProject } from '~/lib/area'
import { totalOf } from '~/lib/issue-lists'
import { heldWhile, queries } from '~/lib/queries'
import { useOrganizationIfAny, useProjectIfAny, useScope } from '~/lib/scope'
import { useSettings } from '~/lib/settings-sections'
import { useAdvanced } from '~/lib/view'
import { LOCKED_NAV, type NavItem, navOf, ORGANIZATION_NAV, PROJECT_NAV } from './nav'

function useAreaNav(): NavItem[] {
  const area = useArea()
  const { account, server } = useSettings()
  const hasOrganization = useOrganizationIfAny() !== undefined
  return {
    project: PROJECT_NAV,
    organization: hasOrganization ? ORGANIZATION_NAV : LOCKED_NAV,
    account: navOf(account.sections),
    server: navOf(server.sections),
  }[area]
}

/** What the search opens: every page, also the ones that this view leaves out of the menu. */
export function useSearchableNav() {
  const project = useProjectIfAny()
  const organization = useOrganizationIfAny()
  if (!organization) return []
  return project ? [...PROJECT_NAV, ORGANIZATION_NAV[0]!] : ORGANIZATION_NAV
}

/** The open issues of every service. The list of issues reads the same ones, and it stands still while one of them is open, also as a page. */
export function useIssues(project: string | undefined) {
  const { environment } = useScope()
  const { open } = usePanel()
  const fromPanel = useLocation({ select: ({ state }) => state.fromPanel })
  const inList = useMatchRoute()({ to: '/issues' })
  return useQuery({
    ...queries.issues({ project: project ?? '', environment, service: 'all' }),
    enabled: project !== undefined,
    throwOnError: false,
    ...heldWhile(fromPanel || (inList && open)),
  })
}

/** The menu items for this page, which one is open, and how many things in each wait for someone. */
export function useNav() {
  const nav = useAreaNav()
  const project = useShownProject()
  const advanced = useAdvanced()
  const matchRoute = useMatchRoute()
  const issues = useIssues(project?.slug)
  const alerts = useQuery({
    ...queries.firingAlerts(project?.slug ?? ''),
    enabled: project !== undefined,
    throwOnError: false,
  })
  const counts: Partial<Record<string, number>> = {
    '/issues': issues.data && totalOf(issues.data.open).count,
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
