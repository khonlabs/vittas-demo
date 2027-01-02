import { useQuery } from '@tanstack/react-query'
import type { TraceDetail } from '@vittas/contracts'
import { TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
import { AskAi } from '~/features/ai/ask-ai'
import { ShareMenu } from '~/features/share/share-menu'
import { traceMarkdown } from '~/lib/markdown'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { TraceStory } from './trace-story'

type RequestDetailsProps = {
  detail: TraceDetail
  /** The span to show first. */
  step?: string
}

/** One request with its logs and metrics, on its page and in a panel. */
export function RequestDetails({ detail, step }: RequestDetailsProps) {
  const { project } = useScope()
  const { id, method, failed } = detail.trace
  const logs = useQuery(queries.traceLogs(project, id))
  const metrics = useQuery(queries.traceMetrics(project, id))
  const canEdit = useCanEdit()
  return (
    <>
      <TraceStory
        detail={detail}
        logs={logs.data}
        metrics={metrics.data}
        step={step}
        actions={
          <>
            <AskAi
              subject={{ kind: 'trace', id }}
              what={method === 'JOB' ? 'job' : 'request'}
              hasFailed={failed}
            />
            <ShareMenu
              page={{ kind: 'trace', id }}
              toMarkdown={(url) => traceMarkdown(detail, { logs: logs.data, metrics: metrics.data }, url)}
            />
          </>
        }
        whenNotKept={
          canEdit && (
            <TextLink to="/settings/connect" hash="sampling">
              Choose which traces to keep
            </TextLink>
          )
        }
      />
      {logs.isLoadingError && <SectionError query={logs} />}
      {metrics.isLoadingError && <SectionError query={metrics} />}
    </>
  )
}
