import {
  AccountIcon,
  AiIcon,
  AlertsIcon,
  AssistantIcon,
  ConnectIcon,
  EmailIcon,
  type Icon,
  MembersIcon,
  OrganizationIcon,
  ProjectIcon,
  UsageIcon,
} from '~/icons'
import { useCanEdit, useProjectIfAny } from './scope'
import { useCurrentUser } from './session'

type SettingsTarget =
  | '/settings/connect'
  | '/settings/project'
  | '/settings/usage'
  | '/settings/organization'
  | '/settings/members'
  | '/settings/notifications'
  | '/settings/account'
  | '/settings/assistants'
  | '/settings/email'
  | '/settings/ai'

type SettingsSection = {
  to: SettingsTarget
  label: string
  Icon: Icon
  /**
   * `admin` for people who manage this organization, `operator` for settings every organization shares.
   * The API must use the matching guard as well.
   */
  only?: 'admin' | 'operator'
  /** Has nothing to show in an organization without projects. */
  needsProject?: boolean
}

type SettingsGroup = { title: string; sections: SettingsSection[] }

/** Menu of the settings, by what a change reaches. A new page is one line here plus a `routes/_app/settings.<name>.tsx` file. */
const GROUPS: SettingsGroup[] = [
  {
    title: 'Project',
    sections: [
      { to: '/settings/connect', label: 'Connect', Icon: ConnectIcon, only: 'admin', needsProject: true },
      { to: '/settings/project', label: 'General', Icon: ProjectIcon, only: 'admin', needsProject: true },
    ],
  },
  {
    title: 'Organization',
    sections: [
      { to: '/settings/organization', label: 'General', Icon: OrganizationIcon },
      { to: '/settings/members', label: 'Members', Icon: MembersIcon },
      { to: '/settings/notifications', label: 'Notifications', Icon: AlertsIcon, only: 'admin' },
      { to: '/settings/usage', label: 'Usage', Icon: UsageIcon },
      { to: '/settings/ai', label: 'AI', Icon: AiIcon, only: 'admin' },
    ],
  },
  {
    title: 'You',
    sections: [
      { to: '/settings/account', label: 'My account', Icon: AccountIcon },
      { to: '/settings/assistants', label: 'AI assistants', Icon: AssistantIcon },
    ],
  },
  {
    title: 'This server',
    sections: [{ to: '/settings/email', label: 'Email', Icon: EmailIcon, only: 'operator' }],
  },
]

/** The settings that this person can open. */
export function useSettingsSections(): SettingsGroup[] {
  const allowed = { admin: useCanEdit(), operator: useCurrentUser().isOperator }
  const hasProject = useProjectIfAny() !== undefined
  return GROUPS.map(({ title, sections }) => ({
    title,
    sections: sections.filter(
      ({ only, needsProject }) => (!only || allowed[only]) && (hasProject || !needsProject),
    ),
  })).filter(({ sections }) => sections.length > 0)
}
