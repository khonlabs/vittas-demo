import type { Project } from '@vitthas/contracts'
import {
  AlertsIcon,
  DeployIcon,
  type Icon,
  IssueIcon,
  LogsIcon,
  MetricsIcon,
  OverviewIcon,
  ProjectsIcon,
  SettingsIcon,
  TrafficIcon,
  UptimeIcon,
} from '~/icons'

type NavTarget =
  | '/'
  | '/projects'
  | '/issues'
  | '/traffic'
  | '/logs'
  | '/metrics'
  | '/deploys'
  | '/uptime'
  | '/alerts'
  | '/settings'
  | '/settings/organization'

type NavItem = {
  to: NavTarget
  label: string
  Icon: Icon
  /** Also in the bar at the bottom of small screens, which has room for four. */
  pinned?: boolean
  /** Only in the menu of the Advanced view. Other pages show the part of it that most people need. */
  advanced?: boolean
  /** Pages below this one that have an address of their own. */
  also?: ('/errors/$fingerprint' | '/traces/$traceId' | '/routes/$routeId')[]
}

const PROJECT_NAV: NavItem[] = [
  { to: '/', label: 'Overview', Icon: OverviewIcon, pinned: true },
  { to: '/issues', label: 'Issues', Icon: IssueIcon, pinned: true, also: ['/errors/$fingerprint'] },
  {
    to: '/traffic',
    label: 'Traffic',
    Icon: TrafficIcon,
    pinned: true,
    also: ['/traces/$traceId', '/routes/$routeId'],
  },
  { to: '/logs', label: 'Logs', Icon: LogsIcon, pinned: true },
  { to: '/metrics', label: 'Metrics', Icon: MetricsIcon, advanced: true },
  { to: '/deploys', label: 'Deploys', Icon: DeployIcon },
  { to: '/uptime', label: 'Uptime', Icon: UptimeIcon },
  { to: '/alerts', label: 'Alerts', Icon: AlertsIcon },
  { to: '/settings', label: 'Settings', Icon: SettingsIcon },
]

/** For pages about the whole organization, and all there is while it has no projects. */
const ORGANIZATION_NAV: NavItem[] = [
  { to: '/projects', label: 'Projects', Icon: ProjectsIcon, pinned: true },
  { to: '/settings/organization', label: 'Settings', Icon: SettingsIcon, pinned: true },
]

export const navFor = (project: Project | undefined) => (project ? PROJECT_NAV : ORGANIZATION_NAV)

/** What the search opens: every page, also the ones that this view leaves out of the menu. */
export const searchableNav = (project: Project | undefined) =>
  project ? [...PROJECT_NAV, ORGANIZATION_NAV[0]] : ORGANIZATION_NAV
