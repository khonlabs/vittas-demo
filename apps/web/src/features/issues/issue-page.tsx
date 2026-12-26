import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { StatusActions } from '~/components/status-actions'
import { ExplanationSection } from '~/features/explanation/explanation-section'
import { useIssueStatus } from '~/hooks/use-issue-status'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { IssueStory } from './issue-story'

export function IssuePage() {
  const { project } = useScope()
  const { issueId } = useParams({ from: '/_app/issues/$issueId' })
  const { data: issue } = useSuspenseQuery(queries.issue(project, issueId))
  const setStatus = useIssueStatus()
  const canEdit = useCanEdit()
  return (
    <IssueStory
      issue={issue}
      actions={
        canEdit && <StatusActions status={issue.status} onChange={(status) => setStatus(issue, status)} />
      }
      explanation={<ExplanationSection issueId={issue.id} />}
    />
  )
}
