import {
  AccountIcon,
  AiIcon,
  AlertsIcon,
  AssistantIcon,
  ConnectIcon,
  EmailIcon,
  type Icon,
  KeyIcon,
  MembersIcon,
  OrganizationIcon,
  ProjectIcon,
  StorageIcon,
  TransferIcon,
  UsageIcon,
} from '~/icons'
import type { Area } from './area'
import { useCanEdit, useOrganizationIfAny, useProjectIfAny } from './scope'
import { useCurrentUser } from './session'

export type SettingsTarget =
  | '/settings/connect'
  | '/settings/api-keys'
  | '/settings/project'
  | '/settings/usage'
  | '/settings/export'
  | '/organization'
  | '/organization/members'
  | '/organization/notifications'
  | '/organization/usage'
  | '/organization/ai'
  | '/organization/transfer'
  | '/account'
  | '/account/assistants'
  | '/server/email'
  | '/server/storage'
  | '/server/transfer'

export type SettingsSection = {
  to: SettingsTarget
  label: string
  Icon: Icon
  /**
   * `admin` for people who manage this organization, `operator` for settings every organization shares.
   * The API must use the matching guard as well.
   */
  only?: 'admin' | 'operator'
}

type SettingsGroup = { title: string; sections: SettingsSection[] }

/**
 * The settings of each area, by what a change reaches, so nobody changes something for others while they think it is only for them.
 * A new page is one line here plus a file in `routes/_app`.
 */
const SETTINGS: Record<Area, SettingsGroup> = {
  project: {
    title: 'Project settings',
    sections: [
      { to: '/settings/connect', label: 'Connect', Icon: ConnectIcon, only: 'admin' },
      { to: '/settings/api-keys', label: 'API keys', Icon: KeyIcon, only: 'admin' },
      { to: '/settings/project', label: 'General', Icon: ProjectIcon, only: 'admin' },
      { to: '/settings/usage', label: 'Usage', Icon: UsageIcon },
      { to: '/settings/export', label: 'Export', Icon: TransferIcon, only: 'admin' },
    ],
  },
  organization: {
    title: 'Organization settings',
    sections: [
      { to: '/organization', label: 'General', Icon: OrganizationIcon },
      { to: '/organization/members', label: 'Members', Icon: MembersIcon },
      { to: '/organization/notifications', label: 'Notifications', Icon: AlertsIcon, only: 'admin' },
      { to: '/organization/usage', label: 'Usage', Icon: UsageIcon },
      { to: '/organization/ai', label: 'AI', Icon: AiIcon, only: 'admin' },
      { to: '/organization/transfer', label: 'Export and import', Icon: TransferIcon, only: 'admin' },
    ],
  },
  account: {
    title: 'My account',
    sections: [
      { to: '/account', label: 'Profile', Icon: AccountIcon },
      { to: '/account/assistants', label: 'AI assistants', Icon: AssistantIcon },
    ],
  },
  server: {
    title: 'Server settings',
    sections: [
      { to: '/server/email', label: 'Email', Icon: EmailIcon, only: 'operator' },
      { to: '/server/storage', label: 'Storage', Icon: StorageIcon, only: 'operator' },
      { to: '/server/transfer', label: 'Export and import', Icon: TransferIcon, only: 'operator' },
    ],
  },
}

/** The settings of each area that this person can open. */
export function useSettings(): Record<Area, SettingsGroup> {
  const allowed = { admin: useCanEdit(), operator: useCurrentUser().isOperator }
  const open = ({ title, sections }: SettingsGroup, exists = true) => ({
    title,
    sections: exists ? sections.filter(({ only }) => !only || allowed[only]) : [],
  })
  return {
    project: open(SETTINGS.project, useProjectIfAny() !== undefined),
    organization: open(SETTINGS.organization, useOrganizationIfAny() !== undefined),
    account: open(SETTINGS.account),
    server: open(SETTINGS.server),
  }
}
