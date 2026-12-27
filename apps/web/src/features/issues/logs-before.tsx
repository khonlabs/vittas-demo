import type { ErrorDetail } from '@vitthas/contracts'
import { around } from '@vitthas/core/time-range'
import { LogList } from '~/components/log-list'
import { ActionLink, Section } from '~/components/page'
import { ms } from '~/lib/format'

/** What the app wrote until the latest time it happened, so people see how it got there. Many apps write nothing. */
export function LogsBefore({ group, logsBefore: logs, traces }: ErrorDetail) {
  if (logs.length === 0) return null
  const inRequest = group.routeId !== ''
  return (
    <Section
      title="What led to it"
      note={
        inRequest
          ? 'The last logs of the latest request with this error'
          : `What ${group.service} wrote in the minute before the latest time`
      }
      actions={
        inRequest ? (
          traces[0] && (
            <ActionLink to="/traces/$traceId" params={{ traceId: traces[0].id }}>
              Open this request
            </ActionLink>
          )
        ) : (
          <ActionLink to="/logs" search={{ range: around(group.lastSeen) }}>
            Open all logs around that time
          </ActionLink>
        )
      }
    >
      <LogList
        logs={logs}
        label="Logs before the error"
        when={({ ts }) => `${ms(Math.max(0, group.lastSeen - ts))} before`}
        hideService={new Set(logs.map(({ service }) => service)).size === 1}
      />
    </Section>
  )
}
