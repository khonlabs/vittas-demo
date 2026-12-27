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
import type { SettingsSection, SettingsTarget } from '~/lib/settings-sections'

type NavTarget =
  | '/'
  | '/projects'
  | '/issues'
  | '/requests'
  | '/logs'
  | '/metrics'
  | '/deploys'
  | '/uptime'
  | '/alerts'
  | '/settings'
  | SettingsTarget

export type NavItem = {
  to: NavTarget
  label: string
  Icon: Icon
  /** Not marked for the pages below it, because they have an item of their own. */
  exact?: boolean
  /** Also in the bar at the bottom of small screens, which has room for four. */
  pinned?: boolean
  /** Only in the menu of the Advanced view. Other pages show the part of it that most people need. */
  advanced?: boolean
  /** Shown to people without an organization, so they see what they get, but it leads nowhere yet. */
  disabled?: boolean
  /** Pages below this one that have an address of their own. */
  also?: ('/errors/$fingerprint' | '/traces/$traceId' | '/routes/$routeId')[]
}

export const PROJECT_NAV: NavItem[] = [
  { to: '/', label: 'Overview', Icon: OverviewIcon, pinned: true, exact: true },
  { to: '/issues', label: 'Issues', Icon: IssueIcon, pinned: true, also: ['/errors/$fingerprint'] },
  {
    to: '/requests',
    label: 'Requests',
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
export const ORGANIZATION_NAV: NavItem[] = [
  { to: '/projects', label: 'Projects', Icon: ProjectsIcon, pinned: true },
  { to: '/organization', label: 'Settings', Icon: SettingsIcon, pinned: true },
]

export const LOCKED = 'Create an organization first'

/** Before someone is in an organization. */
export const LOCKED_NAV: NavItem[] = PROJECT_NAV.map((item) => ({ ...item, disabled: true }))

/** An account and the server have so few pages that all of them are in the menu. */
export const navOf = (sections: SettingsSection[]): NavItem[] =>
  sections.map(({ to, label, Icon }) => ({ to, label, Icon, pinned: true, exact: true }))
