import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import type { ErrorDetail } from '@vitthas/contracts'
import { Section } from '~/components/page'
import { StatusActions } from '~/components/status-actions'
import { TraceTable } from '~/components/trace-table'
import { ExplanationSection } from '~/features/explanation/explanation-section'
import { ShareMenu } from '~/features/share/share-menu'
import { errorMarkdown } from '~/lib/markdown'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { ErrorStory } from './error-story'
import { useErrorStatus } from './use-error-status'

export function ErrorPage() {
  const { project } = useScope()
  const { fingerprint } = useParams({ from: '/_app/errors/$fingerprint' })
  const { data } = useSuspenseQuery(queries.error(project, fingerprint))
  const { group, issueId } = data
  const setStatus = useErrorStatus()
  const canEdit = useCanEdit()
  return (
    <ErrorStory
      detail={data}
      actions={
        <>
          <ShareMenu
            page={{ kind: 'error', id: fingerprint }}
            toMarkdown={(url) => errorMarkdown(data, url)}
          />
          {canEdit && <StatusActions status={group.status} onChange={(status) => setStatus(group, status)} />}
        </>
      }
      explanation={issueId && <ExplanationSection issueId={issueId} />}
      requests={<Requests {...data} />}
    />
  )
}

function Requests({ traces, requests, occurrences }: ErrorDetail) {
  if (traces.length === 0) return null
  const handled = requests.total > 0 && requests.failed === 0
  return (
    <Section
      title="Recent requests with this error"
      note={
        handled &&
        `None of them failed in the last 24 hours. ${occurrences.uncaught > 0 ? 'The app had already answered.' : 'The app handled the error, or it had already answered.'}`
      }
    >
      <TraceTable label="Recent requests with this error" traces={traces} />
    </Section>
  )
}
