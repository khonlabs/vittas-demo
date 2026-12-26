import type { TraceLogs as Logs, TraceSummary } from '@vitthas/contracts'
import { LogList } from '~/components/log-list'
import { Section } from '~/components/page'
import { Button } from '~/components/ui/button'
import { count, int, ms } from '~/lib/format'

type TraceLogsProps = {
  trace: TraceSummary
  logs: Logs
  /** Without this, the steps of the request were not kept. */
  onShowStep?: (id: string) => void
}

/** What the apps wrote while they handled this request, in order. Most requests write nothing. */
export function TraceLogs({ trace, logs: { total, items }, onShowStep }: TraceLogsProps) {
  if (total === 0) return null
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
