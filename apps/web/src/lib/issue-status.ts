import type { IssueStatus } from '@vittas/contracts'

export const STATUS_LABEL: Record<IssueStatus, string> = {
  open: 'Open',
  resolved: 'Resolved',
  ignored: 'Ignored',
}
