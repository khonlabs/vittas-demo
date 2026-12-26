import type { LogLevel } from '@vitthas/semantics'
import type { SimTrace } from './generate'
import { rngFrom } from './random'
import type { Failure, Scenario } from './scenario'

export type SimLog = {
  traceId: string
  spanId: string
  service: string
  ts: number
  level: LogLevel
  logger: string
  message: string
  attributes?: Record<string, string | number>
  error?: Failure
}

/** A request that handled the error and answered successfully is only worth a warning. */
const levelOfError = ({ status }: SimTrace): LogLevel => (status < 500 ? 'warn' : 'error')

/** What the services wrote to their logs while they worked on this trace. The same trace always gives the same lines. */
export function logsOf(scenario: Scenario, trace: SimTrace): SimLog[] {
  // Its own random numbers, so what a service logs never changes the traces
  const r = rngFrom(Number.parseInt(trace.id.slice(0, 8), 16))
  const lines = trace.spans.flatMap((span) => {
    const { service, name, error } = span.node
    const written = { traceId: trace.id, spanId: span.id, service, ts: span.start + span.duration }
    const own = scenario.logs
      .filter((log) => log.service === service && log.step === name && !!log.failed === span.failed)
      .map(({ level, logger, line }): SimLog => ({ ...written, level, logger, ...line(r) }))
    return error
      ? [...own, { ...written, level: levelOfError(trace), logger: '', message: error.message, error }]
      : own
  })
  const [entry] = trace.spans
  return [
    ...lines,
    {
      traceId: trace.id,
      spanId: entry!.id,
      service: entry!.node.service,
      ts: entry!.start + entry!.duration,
      level: 'info',
      logger: 'requests',
      message:
        entry!.node.layer === 'job'
          ? `${entry!.node.name} ${trace.status < 500 ? 'finished' : 'failed'}`
          : `${entry!.node.name} answered ${trace.status}`,
      attributes: { durationMs: Math.round(entry!.duration) },
    },
  ]
}
