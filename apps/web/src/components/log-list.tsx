import type { Log } from '@vittas/contracts'
import type { LogLevel } from '@vittas/semantics'
import { cn } from 'cn'
import type { ReactNode } from 'react'
import { CodeText } from '~/components/code-text'
import { OnEnvironment } from '~/components/on-environment'
import { List } from '~/components/page'
import { ChevronRightIcon } from '~/icons'

const LEVELS: Record<LogLevel, { label: string; className: string }> = {
  trace: { label: 'Trace', className: 'text-muted-foreground' },
  debug: { label: 'Debug', className: 'text-muted-foreground' },
  info: { label: 'Info', className: 'text-muted-foreground' },
  warn: { label: 'Warning', className: 'font-medium text-warn-ink' },
  error: { label: 'Error', className: 'font-medium text-critical-ink' },
  fatal: { label: 'Fatal', className: 'font-medium text-critical-ink' },
}

export const LogLevelText = ({ level }: { level: LogLevel }) => (
  <span className={cn('whitespace-nowrap', LEVELS[level].className)}>{LEVELS[level].label}</span>
)

/** An app can end a line with an error. These are the names that every OpenTelemetry SDK gives its parts. */
const ERROR = { type: 'exception.type', message: 'exception.message', stack: 'exception.stacktrace' }
const ERROR_PARTS = Object.values(ERROR)

/** Logs have no id. Lines that are the same in every way are told apart by their order, so an open line stays open when new ones come in. */
function keysOf(logs: Log[]) {
  const seen = new Map<string, number>()
  return logs.map(({ ts, service, spanId, message }) => {
    const line = JSON.stringify([ts, service, spanId, message])
    const before = seen.get(line) ?? 0
    seen.set(line, before + 1)
    return `${line} ${before}`
  })
}

type LogListProps<Line extends Log> = {
  logs: Line[]
  label: string
  /** When a line was written, such as the time of day, or how far into the request. */
  when: (log: Log) => string
  /** Leaves out the service when they are all from the same one. */
  hideService?: boolean
  /** Says where each line was written, when they can be from several environments. */
  showEnvironment?: boolean
  /** Where to go from here, shown in an open line. */
  actions?: (log: Line) => ReactNode
}

/** What apps wrote to their log, one line each. Click a line to see the values and the error that came with it. */
export function LogList<Line extends Log>({
  logs,
  label,
  when,
  hideService,
  showEnvironment,
  actions,
}: LogListProps<Line>) {
  const keys = keysOf(logs)
  return (
    <List aria-label={label}>
      {logs.map((log, i) => (
        <li key={keys[i]}>
          <details className="group text-xs">
            <summary className="grid list-none grid-cols-[1rem_auto_minmax(0,1fr)] gap-x-3 px-3 py-2 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[1rem_auto_4rem_minmax(0,1fr)]">
              <ChevronRightIcon className="mt-px text-muted-foreground transition-transform group-open:rotate-90" />
              <time
                dateTime={new Date(log.ts).toISOString()}
                className="whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {when(log)}
              </time>
              <LogLevelText level={log.level} />
              <span className="flex min-w-0 gap-3 max-sm:col-span-2 max-sm:col-start-2">
                <span className="min-w-0 flex-1 truncate group-open:break-words group-open:whitespace-pre-wrap">
                  {log.message || log.attributes[ERROR.message]}
                </span>
                {!hideService && (
                  <span className="shrink-0 text-muted-foreground">
                    {log.service}
                    {showEnvironment && <OnEnvironment name={log.environment} />}
                  </span>
                )}
              </span>
            </summary>
            <LogDetail log={log} actions={actions?.(log)} />
          </details>
        </li>
      ))}
    </List>
  )
}

function LogDetail({ log, actions }: { log: Log; actions?: ReactNode }) {
  const { logger, service, version, environment, attributes } = log
  const stack = attributes[ERROR.stack]
  const facts = Object.entries({ logger, service, version, environment, ...attributes }).filter(
    // The stack trace already starts with the type and the message
    ([name, value]) => value && !(stack && ERROR_PARTS.includes(name)),
  )
  return (
    <div className="space-y-3 px-3 pt-1 pb-4 pl-10">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1">
        {facts.map(([name, value]) => (
          <div key={name} className="col-span-2 grid grid-cols-subgrid">
            <dt className="max-w-60 break-words text-muted-foreground">{name}</dt>
            <dd className="break-words whitespace-pre-wrap">{value}</dd>
          </div>
        ))}
      </dl>
      {stack && <CodeText>{stack}</CodeText>}
      {actions}
    </div>
  )
}
