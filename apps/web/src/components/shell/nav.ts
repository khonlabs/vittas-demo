import type { Project } from '@vitthas/contracts'
import {
  AlertsIcon,
  ConnectIcon,
  DeployIcon,
  ErrorIcon,
  ExploreIcon,
  type Icon,
  IssueIcon,
  LogsIcon,
  MetricsIcon,
  OverviewIcon,
  PerformanceIcon,
  ProjectsIcon,
  RequestsIcon,
  SettingsIcon,
  TrafficIcon,
  UsageIcon,
} from '~/icons'

type NavTarget =
  | '/'
  | '/projects'
  | '/usage'
  | '/issues'
  | '/traffic'
  | '/performance'
  | '/requests'
  | '/logs'
  | '/metrics'
  | '/explore'
  | '/errors'
  | '/deploys'
  | '/alerts'
  | '/connect'
  | '/settings'
  | '/settings/organization'

type NavItem = {
  to: NavTarget
  label: string
  Icon: Icon
  /** Also in the bar at the bottom of small screens, which has room for four. */
  pinned?: boolean
  /** Opened now and then, so it stays out of the way at the bottom of the menu. */
  setup?: boolean
  /** Members have nothing to do there. */
  adminOnly?: boolean
  /** Only in the menu of the Advanced view. This page shows the most useful part of it, so in Normal it counts as part of that. */
  partOf?: NavTarget
  /** Pages below this one that have an address of their own. */
  also?: ('/traces/$traceId' | '/routes/$routeId')[]
}

const PROJECT_NAV: NavItem[] = [
  { to: '/', label: 'Overview', Icon: OverviewIcon, pinned: true },
  { to: '/issues', label: 'Issues', Icon: IssueIcon, pinned: true },
  { to: '/traffic', label: 'Traffic', Icon: TrafficIcon },
  { to: '/performance', label: 'Performance', Icon: PerformanceIcon, also: ['/routes/$routeId'] },
  { to: '/requests', label: 'Requests', Icon: RequestsIcon, pinned: true, also: ['/traces/$traceId'] },
  { to: '/logs', label: 'Logs', Icon: LogsIcon },
  { to: '/deploys', label: 'Deploys', Icon: DeployIcon },
  { to: '/alerts', label: 'Alerts', Icon: AlertsIcon, pinned: true },
  { to: '/errors', label: 'Errors', Icon: ErrorIcon, partOf: '/issues' },
  { to: '/metrics', label: 'Metrics', Icon: MetricsIcon, partOf: '/performance' },
  { to: '/explore', label: 'Explore', Icon: ExploreIcon, partOf: '/requests' },
  { to: '/connect', label: 'Connect', Icon: ConnectIcon, setup: true, adminOnly: true },
  { to: '/settings', label: 'Settings', Icon: SettingsIcon, setup: true },
]

/** For pages about the whole organization, and all there is while it has no projects. */
const ORGANIZATION_NAV: NavItem[] = [
  { to: '/projects', label: 'Projects', Icon: ProjectsIcon, pinned: true },
  { to: '/usage', label: 'Usage', Icon: UsageIcon, pinned: true },
  { to: '/settings/organization', label: 'Settings', Icon: SettingsIcon, pinned: true, setup: true },
]

const visibleTo = (canEdit: boolean) => (item: NavItem) => canEdit || !item.adminOnly

export const navFor = (project: Project | undefined, canEdit: boolean) =>
  (project ? PROJECT_NAV : ORGANIZATION_NAV).filter(visibleTo(canEdit))

/** What the search opens: the menu of this page, and the pages of the organization that it leaves out. */
export const searchableNav = (project: Project | undefined, canEdit: boolean) =>
  (project ? [...PROJECT_NAV, ...ORGANIZATION_NAV.filter(({ setup }) => !setup)] : ORGANIZATION_NAV).filter(
    visibleTo(canEdit),
  )
