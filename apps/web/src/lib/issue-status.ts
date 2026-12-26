import type { IssueStatus } from '@vitthas/contracts'
import { type Icon, IgnoreIcon, IssueIcon, OkIcon } from '~/icons'

export const STATUS_ICON: Record<IssueStatus, Icon> = {
  open: IssueIcon,
  resolved: OkIcon,
  ignored: IgnoreIcon,
}

export const STATUS_LABEL: Record<IssueStatus, string> = {
  open: 'Open',
  resolved: 'Resolved',
  ignored: 'Ignored',
}
