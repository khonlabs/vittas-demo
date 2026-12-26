import { Bot, Boxes, Building2, CircleUser, type LucideIcon, Mail, Sparkles, Users } from 'lucide-react'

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
  Icon: LucideIcon
  /**
   * `admin` for people who manage this organization, `operator` for settings every organization shares.
   * The API must use the matching guard as well.
   */
  only?: 'admin' | 'operator'
}

/** Menu of the settings page. A new section is one line here plus a `routes/_app/settings.<name>.tsx` file. */
const SECTIONS: SettingsSection[] = [
  { to: '/settings/project', label: 'This project', Icon: Boxes, only: 'admin' },
  { to: '/settings/organization', label: 'Organization', Icon: Building2 },
  { to: '/settings/members', label: 'Members', Icon: Users },
  { to: '/settings/ai', label: 'AI', Icon: Sparkles, only: 'admin' },
  { to: '/settings/account', label: 'My account', Icon: CircleUser },
  { to: '/settings/assistants', label: 'AI assistants', Icon: Bot },
  { to: '/settings/email', label: 'Email', Icon: Mail, only: 'operator' },
]

type Viewer = { isOperator: boolean; canEdit: boolean; hasProject: boolean }

export function sectionsFor({ isOperator, canEdit, hasProject }: Viewer) {
  const allowed = { admin: canEdit, operator: isOperator }
  return SECTIONS.filter(
    ({ to, only }) => (!only || allowed[only]) && (hasProject || to !== '/settings/project'),
  )
}
