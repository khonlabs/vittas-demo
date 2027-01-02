import type { IssueDetail } from '@vittas/contracts'
import { StatusActions } from '~/components/status-actions'
import { ExplanationSection } from '~/features/explanation/explanation-section'
import { ShareMenu } from '~/features/share/share-menu'
import { useIssueStatus } from '~/hooks/use-issue-status'
import { issueMarkdown } from '~/lib/markdown'
import { useCanEdit } from '~/lib/scope'
import { IssueStory } from './issue-story'

/** One issue with what people can do about it, on its page and in a panel. */
export function IssueDetails({ issue }: { issue: IssueDetail }) {
  const setStatus = useIssueStatus()
  const canEdit = useCanEdit()
  return (
    <IssueStory
      issue={issue}
      actions={
        <>
          <ShareMenu page={{ kind: 'issue', id: issue.id }} toMarkdown={(url) => issueMarkdown(issue, url)} />
          {canEdit && <StatusActions status={issue.status} onChange={(status) => setStatus(issue, status)} />}
        </>
      }
      explanation={<ExplanationSection issueId={issue.id} />}
    />
  )
}
