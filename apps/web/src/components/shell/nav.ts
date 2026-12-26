import type { Project } from '@vitthas/contracts'
import {
  BellRing,
  Bug,
  ChartLine,
  CircleAlert,
  Gauge,
  LayoutDashboard,
  LayoutGrid,
  ListTree,
  type LucideIcon,
  PlugZap,
  Rocket,
  Route as RouteIcon,
  ScrollText,
  Settings,
} from 'lucide-react'

type NavTarget =
  | '/'
  | '/projects'
  | '/usage'
  | '/issues'
  | '/requests'
  | '/logs'
  | '/metrics'
  | '/routes'
  | '/errors'
  | '/deploys'
  | '/alerts'
  | '/connect'
  | '/settings'
  | '/settings/organization'

type NavItem = {
  to: NavTarget
  label: string
  Icon: LucideIcon
  /** Also in the bar at the bottom of small screens, which has room for four. */
  pinned?: boolean
  /** Opened now and then, so it stays out of the way at the bottom of the menu. */
  setup?: boolean
  /** Members have nothing to do there. */
  adminOnly?: boolean
}

const PROJECT_NAV: NavItem[] = [
  { to: '/', label: 'Overview', Icon: LayoutDashboard, pinned: true },
  { to: '/issues', label: 'Issues', Icon: CircleAlert, pinned: true },
  { to: '/requests', label: 'Requests', Icon: ListTree, pinned: true },
  { to: '/logs', label: 'Logs', Icon: ScrollText },
  { to: '/metrics', label: 'Metrics', Icon: ChartLine },
  { to: '/routes', label: 'Routes', Icon: RouteIcon },
  { to: '/errors', label: 'Errors', Icon: Bug },
  { to: '/deploys', label: 'Deploys', Icon: Rocket },
  { to: '/alerts', label: 'Alerts', Icon: BellRing, pinned: true },
  { to: '/connect', label: 'Connect', Icon: PlugZap, setup: true, adminOnly: true },
  { to: '/settings', label: 'Settings', Icon: Settings, setup: true },
]

/** For pages about the whole organization, and all there is while it has no projects. */
const ORGANIZATION_NAV: NavItem[] = [
  { to: '/projects', label: 'Projects', Icon: LayoutGrid, pinned: true },
  { to: '/usage', label: 'Usage', Icon: Gauge, pinned: true },
  { to: '/settings/organization', label: 'Settings', Icon: Settings, pinned: true, setup: true },
]

const visibleTo = (canEdit: boolean) => (item: NavItem) => canEdit || !item.adminOnly

export const navFor = (project: Project | undefined, canEdit: boolean) =>
  (project ? PROJECT_NAV : ORGANIZATION_NAV).filter(visibleTo(canEdit))

/** What the search opens: the menu of this page, and the pages of the organization that it leaves out. */
export const searchableNav = (project: Project | undefined, canEdit: boolean) =>
  (project ? [...PROJECT_NAV, ...ORGANIZATION_NAV.filter(({ setup }) => !setup)] : ORGANIZATION_NAV).filter(
    visibleTo(canEdit),
  )
