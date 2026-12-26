import type { ErrorDetail } from '@vitthas/contracts'
import { LogList } from '~/components/log-list'
import { Section, TextLink } from '~/components/page'
import { ms } from '~/lib/format'

/** What the app wrote until the latest time it happened, so people see how it got there. Many apps write nothing. */
export function LogsBefore({
  group,
  logsBefore: logs,
  traces,
  className,
}: ErrorDetail & { className?: string }) {
  if (logs.length === 0) return null
  const inRequest = group.routeId !== ''
  return (
    <Section
      className={className}
      title="Logs before the error"
      note={
        inRequest
          ? 'The last logs of the latest request with this error'
          : `What ${group.service} wrote in the minute before the latest time`
      }
      actions={
        inRequest &&
        traces[0] && (
          <TextLink to="/traces/$traceId" params={{ traceId: traces[0].id }} className="text-xs">
            Open this request
          </TextLink>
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
