import type { Project } from '@vitthas/contracts'
import {
  AlertsIcon,
  ConnectIcon,
  DeployIcon,
  ErrorIcon,
  type Icon,
  IssueIcon,
  LogsIcon,
  MetricsIcon,
  OverviewIcon,
  ProjectsIcon,
  RequestsIcon,
  RoutesIcon,
  SettingsIcon,
  UsageIcon,
} from '~/icons'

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
  Icon: Icon
  /** Also in the bar at the bottom of small screens, which has room for four. */
  pinned?: boolean
  /** Opened now and then, so it stays out of the way at the bottom of the menu. */
  setup?: boolean
  /** Members have nothing to do there. */
  adminOnly?: boolean
}

const PROJECT_NAV: NavItem[] = [
  { to: '/', label: 'Overview', Icon: OverviewIcon, pinned: true },
  { to: '/issues', label: 'Issues', Icon: IssueIcon, pinned: true },
  { to: '/requests', label: 'Requests', Icon: RequestsIcon, pinned: true },
  { to: '/logs', label: 'Logs', Icon: LogsIcon },
  { to: '/metrics', label: 'Metrics', Icon: MetricsIcon },
  { to: '/routes', label: 'Routes', Icon: RoutesIcon },
  { to: '/errors', label: 'Errors', Icon: ErrorIcon },
  { to: '/deploys', label: 'Deploys', Icon: DeployIcon },
  { to: '/alerts', label: 'Alerts', Icon: AlertsIcon, pinned: true },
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
