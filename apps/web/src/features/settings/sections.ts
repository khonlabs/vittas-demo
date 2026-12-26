import {
  AccountIcon,
  AiIcon,
  AssistantIcon,
  EmailIcon,
  type Icon,
  MembersIcon,
  OrganizationIcon,
  ProjectIcon,
} from '~/icons'

type SettingsTarget =
  | '/settings/project'
  | '/settings/organization'
  | '/settings/members'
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
}

/** Menu of the settings page. A new section is one line here plus a `routes/_app/settings.<name>.tsx` file. */
const SECTIONS: SettingsSection[] = [
  { to: '/settings/project', label: 'This project', Icon: ProjectIcon, only: 'admin' },
  { to: '/settings/organization', label: 'Organization', Icon: OrganizationIcon },
  { to: '/settings/members', label: 'Members', Icon: MembersIcon },
  { to: '/settings/ai', label: 'AI', Icon: AiIcon, only: 'admin' },
  { to: '/settings/account', label: 'My account', Icon: AccountIcon },
  { to: '/settings/assistants', label: 'AI assistants', Icon: AssistantIcon },
  { to: '/settings/email', label: 'Email', Icon: EmailIcon, only: 'operator' },
]

type Viewer = { isOperator: boolean; canEdit: boolean; hasProject: boolean }

export function sectionsFor({ isOperator, canEdit, hasProject }: Viewer) {
  const allowed = { admin: canEdit, operator: isOperator }
  return SECTIONS.filter(
    ({ to, only }) => (!only || allowed[only]) && (hasProject || to !== '/settings/project'),
  )
}
