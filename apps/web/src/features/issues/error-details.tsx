import type { ErrorDetail } from '@vittas/contracts'
import { isHarmless } from '@vittas/core/impact'
import { cn } from 'cn'
import { Section } from '~/components/page'
import { useRowsOfPanel } from '~/components/side-panel'
import { StatusActions } from '~/components/status-actions'
import { TraceTable } from '~/components/trace-table'
import { AskAi } from '~/features/ai/ask-ai'
import { ExplanationSection } from '~/features/ai/explanation-section'
import { ShareMenu } from '~/features/share/share-menu'
import { errorMarkdown } from '~/lib/markdown'
import { useCanEdit } from '~/lib/scope'
import { ErrorStory } from './error-story'
import { useErrorStatus } from './use-error-status'

/** One error with what people can do about it, on its page and in a panel. */
export function ErrorDetails({ detail }: { detail: ErrorDetail }) {
  const { group, issueId } = detail
  const setStatus = useErrorStatus()
  const canEdit = useCanEdit()
  return (
    <ErrorStory
      detail={detail}
      actions={
        <>
          {issueId && <AskAi key={issueId} subject={{ kind: 'issue', id: issueId }} what="error" />}
          <ShareMenu
            page={{ kind: 'error', id: group.fingerprint }}
            toMarkdown={(url) => errorMarkdown(detail, url)}
          />
          {canEdit && <StatusActions status={group.status} onChange={(status) => setStatus(group, status)} />}
        </>
      }
      explanation={issueId && <ExplanationSection issueId={issueId} />}
      requests={<Requests {...detail} />}
    />
  )
}

function Requests({ group, traces, requests, occurrences }: ErrorDetail) {
  const open = useRowsOfPanel()?.open
  if (traces.length === 0) return null
  const noneFailed = requests.total > 0 && requests.failed === 0 && !isHarmless(group.impact)
  return (
    <Section
      // The facts are already between this list and the panel
      className={cn(open && 'beside-panel [--room-right:21rem]')}
      title="Recent requests with this error"
      note={
        noneFailed &&
        `None of them failed because of it in the last 24 hours.${occurrences.uncaught > 0 ? ' The app had already answered.' : ''}`
      }
    >
      <TraceTable label="Recent requests with this error" traces={traces} />
    </Section>
  )
}
