import type { IssueDetail } from '@vittas/contracts'
import { StatusActions } from '~/components/status-actions'
import { AskAi } from '~/features/ai/ask-ai'
import { ExplanationSection } from '~/features/ai/explanation-section'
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
          <AskAi key={issue.id} subject={{ kind: 'issue', id: issue.id }} what="issue" />
          <ShareMenu page={{ kind: 'issue', id: issue.id }} toMarkdown={(url) => issueMarkdown(issue, url)} />
          {canEdit && <StatusActions status={issue.status} onChange={(status) => setStatus(issue, status)} />}
        </>
      }
      explanation={<ExplanationSection issueId={issue.id} />}
    />
  )
}
