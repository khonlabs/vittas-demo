import { connectClickHouse } from '@vittas/clickhouse'
import { connectPostgres, createSettings } from '@vittas/postgres'
import {
  clickHouseOptions,
  createLogger,
  createSealer,
  onShutdown,
  readEnv,
  readSecret,
} from '@vittas/runtime'
import { answerQuestions } from './jobs/answer-questions'
import { checkUptime } from './jobs/check-uptime'
import { deleteOldTelemetry } from './jobs/delete-old-telemetry'
import { deliverNotifications } from './jobs/deliver-notifications'
import { detectDeployments } from './jobs/detect-deployments'
import { detectIssues } from './jobs/detect-issues'
import { evaluateAlerts } from './jobs/evaluate-alerts'
import { explainIssues } from './jobs/explain-issues'
import { forgetExpiredShares } from './jobs/forget-expired-shares'
import { forgetUnusedAssistants } from './jobs/forget-unused-assistants'
import { groupErrors } from './jobs/group-errors'
import { prepareSamples } from './jobs/prepare-samples'
import { removeDeletedTelemetry } from './jobs/remove-deleted-telemetry'
import { tellNewIssues } from './jobs/tell-new-issues'
import { watchUsageLimits } from './jobs/watch-usage-limits'
import { startScheduler } from './scheduler'
import { createSpareSpace } from './spare-space'

const log = createLogger('worker')
const env = readEnv()
const postgres = connectPostgres(env.DATABASE_URL, { max: 4 })
const clickhouse = connectClickHouse(clickHouseOptions(env))
const settings = createSettings(postgres, await createSealer(await readSecret(env)))

const jobs = [
  detectDeployments,
  groupErrors,
  detectIssues,
  checkUptime,
  evaluateAlerts,
  tellNewIssues,
  watchUsageLimits,
  deliverNotifications,
  explainIssues,
  answerQuestions,
  prepareSamples(env.INGEST_URL),
  removeDeletedTelemetry,
  deleteOldTelemetry(env.SPARE_FILE ? createSpareSpace(env.SPARE_FILE) : null),
  forgetUnusedAssistants,
  forgetExpiredShares,
]
const scheduler = startScheduler(jobs, { postgres, clickhouse, settings, log, publicUrl: env.PUBLIC_URL })
log.info('Background jobs started', { jobs: jobs.map((job) => job.name) })

if (env.HEALTH_PORT)
  Bun.serve({
    hostname: '127.0.0.1',
    port: env.HEALTH_PORT,
    fetch() {
      const late = scheduler.late()
      return Response.json({ late }, { status: late.length > 0 ? 503 : 200 })
    },
  })

onShutdown(log, async () => {
  await scheduler.stop()
  await Promise.all([postgres.close(), clickhouse.close()])
})
