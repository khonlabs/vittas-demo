import { useQuery } from '@tanstack/react-query'
import type { TraceSummary } from '@vitthas/contracts'
import { LogList } from '~/components/log-list'
import { Section } from '~/components/page'
import { SectionError } from '~/components/states'
import { Button } from '~/components/ui/button'
import { count, int, ms } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

type TraceLogsProps = {
  trace: TraceSummary
  /** Without this, the steps of the request were not kept. */
  onShowStep?: (id: string) => void
}

/** What the apps wrote while they handled this request, in order. Most requests write nothing. */
export function TraceLogs({ trace, onShowStep }: TraceLogsProps) {
  const { project } = useScope()
  const query = useQuery(queries.traceLogs(project, trace.id))
  if (query.isError) return <SectionError query={query} />
  if (!query.data?.total) return null
  const { total, items } = query.data
  return (
    <Section
      className="mt-section"
      title={count(total, 'log')}
      note={items.length < total && `Only the first ${int(items.length)} are shown.`}
    >
      <LogList
        logs={items}
        label="Logs of this request"
        when={({ ts }) => ms(Math.max(0, ts - trace.ts))}
        hideService={new Set(items.map(({ service }) => service)).size === 1}
        actions={({ spanId }) =>
          spanId &&
          onShowStep && (
            <Button variant="outline" size="sm" onClick={() => onShowStep(spanId)}>
              Show the step that wrote this
            </Button>
          )
        }
      />
    </Section>
  )
}
