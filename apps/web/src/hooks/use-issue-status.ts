import type { Issue, IssuesPage } from '@vittas/contracts'
import { useStatusChange } from '~/hooks/use-status-change'
import { api } from '~/lib/api'
import { afterChange } from '~/lib/issue-lists'

export const useIssueStatus = () =>
  useStatusChange<Issue>({
    kind: 'issues',
    send: (project, { id }, status) => api.setIssueStatus(project, id, status),
    patch: (data, issue, status) => {
      const known = data as Issue | IssuesPage
      if ('items' in known) return afterChange(known, issue.id, status)
      return known.id === issue.id ? { ...known, status } : known
    },
    nameOf: ({ title }) => title,
  })
