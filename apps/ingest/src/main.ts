import { join } from 'node:path'
import { connectClickHouse } from '@vittas/clickhouse'
import { connectPostgres } from '@vittas/postgres'
import { clickHouseOptions, createLogger, onShutdown, readEnv } from '@vittas/runtime'
import { createKeyResolver } from './api-keys'
import { createApp } from './app'
import { reportDeploy } from './deploys'
import { MAX_BODY_BYTES } from './limits'
import { startPipeline } from './pipeline/pipeline'

/** An upload that stalled must not use up the time that is left to write what was received */
const UPLOAD_GRACE_MS = 5_000

const log = createLogger('ingest')
const env = readEnv()

const postgres = connectPostgres(env.DATABASE_URL, { max: 4 })
const clickhouse = connectClickHouse(clickHouseOptions(env))
const keys = createKeyResolver(postgres, log)
const pipeline = startPipeline({
  clickhouse,
  log,
  policyOf: keys.policyOf,
  waits: {
    idleMs: env.TRACE_IDLE_MS,
    serviceWaitMs: env.TRACE_SERVICE_WAIT_MS,
    maxAgeMs: env.TRACE_MAX_AGE_MS,
  },
  maxBytes: env.INGEST_MEMORY_MB * 1024 * 1024,
})

const server = Bun.serve({
  port: env.INGEST_PORT,
  maxRequestBodySize: MAX_BODY_BYTES,
  // SDKs keep the connection open between batches. Closing it too early would cut it just as the SDK starts sending.
  idleTimeout: 60,
  fetch: createApp({
    keys,
    pipeline,
    reportDeploy: (projectId, input) => reportDeploy({ postgres, clickhouse }, projectId, input),
    // `src` and `dist` are at the same level, so this path works in development and in the image
    sdkDirectory: join(import.meta.dir, '../dist/sdk'),
    log,
  }).fetch,
})
log.info('Ready to receive OTLP', { port: server.port })

onShutdown(log, async () => {
  await Promise.race([server.stop(), Bun.sleep(UPLOAD_GRACE_MS)])
  await server.stop(true)
  await pipeline.stop()
  await Promise.all([postgres.close(), clickhouse.close()])
})
