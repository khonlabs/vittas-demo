import type { ClickHouse } from '@vittas/clickhouse'
import type { JobName } from '@vittas/contracts'
import type { Database, Settings } from '@vittas/postgres'
import type { Logger } from '@vittas/runtime'

/** What every job shares */
export type Resources = {
  postgres: Database
  clickhouse: ClickHouse
  settings: Settings
  log: Logger
  /** Address of the web app, used for links in alert messages */
  publicUrl?: string
}

export type JobContext = Resources & {
  /** The worker is shutting down. Jobs waiting for an external service must stop waiting. */
  signal: AbortSignal
  /** For a run that goes on while there is work: everything that was due before this moment is done */
  doneUntil: (at: number) => void
}

/**
 * One background job.
 * Traces arrive late and the process can stop halfway, so each run may read the same period again and must get the same result.
 */
export type Job = {
  name: JobName
  everyMs: number
  /** The longest that a run takes when all is well. After that, people are told that it is late. 3 minutes without it. */
  takesMs?: number
  /** Throws when it doesn't work, so people hear about it. A problem with one project out of many only goes to the log. */
  run(context: JobContext): Promise<void>
}
