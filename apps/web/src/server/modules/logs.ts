import {
  LogsPageSchema,
  LogsQuerySchema,
  LogVolumeQuerySchema,
  LogVolumeSchema,
  TraceLogsSchema,
} from '@vitthas/contracts'
import { windowOf } from '@vitthas/core'
import { Elysia } from 'elysia'
import type { Context } from '../context'
import { guards } from '../guards'
import { logPageOf, logVolumeOf, selectLogs, traceLogsOf } from '../queries/logs'
import { selectedWindow } from '../queries/window'

export const logs = (context: Context) => {
  const { clickhouse } = context
  return new Elysia({ name: 'logs', prefix: '/projects/:project' })
    .use(guards(context))
    .get('/logs', { project: true, query: LogsQuerySchema, response: LogsPageSchema }, ({ project, query }) =>
      logPageOf(selectLogs(clickhouse, project.id, query, selectedWindow(query)), query.page),
    )
    .get(
      '/log-volume',
      { project: true, query: LogVolumeQuerySchema, response: LogVolumeSchema },
      ({ project, query }) => {
        const window = windowOf(query.range)
        return logVolumeOf(selectLogs(clickhouse, project.id, query, window), window)
      },
    )
    .get('/traces/:trace/logs', { project: true, response: TraceLogsSchema }, ({ project, params }) =>
      traceLogsOf(clickhouse, project.id, params.trace),
    )
}
