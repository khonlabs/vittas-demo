import { setTimeout as sleep } from 'node:timers/promises'
import { type ClickHouse, type CountedProject, rawAs, removeTelemetry } from '@vittas/clickhouse'
import { SAMPLE_PROJECT } from '@vittas/contracts'
import { createApiKey, schema } from '@vittas/postgres'
import { SCENARIOS, simulate } from '@vittas/simulator'
import { eq } from 'drizzle-orm'
import { each } from '../each'
import type { Job, JobContext } from '../job'
import { detectIssuesOf } from './detect-issues'
import { groupErrorsOf } from './group-errors'

const { apiKey, deployment, issue, project } = schema

const SCENARIO = SCENARIOS.find(({ name }) => name === SAMPLE_PROJECT)!

/** People who sign up at the same moment don't wait for each other */
const AT_ONCE = 4
const POLL_MS = 250
/** The receiver waits a few seconds for traces to complete before writing. Longer than this means something is wrong. */
const STORE_TIMEOUT_MS = 60_000

const storedTraces = async ({ query }: ClickHouse, projectId: string) => {
  const [row] = await query
    .table('requests')
    .select([rawAs<number, 'traces'>('uniqExact(trace_id)', 'traces')])
    .where('project_id', 'eq', projectId)
    .execute()
  return row?.traces ?? 0
}

async function waitUntilStored(
  clickhouse: ClickHouse,
  projectId: string,
  traces: number,
  signal: AbortSignal,
) {
  const deadline = Date.now() + STORE_TIMEOUT_MS
  while ((await storedTraces(clickhouse, projectId)) < traces) {
    if (Date.now() > deadline) throw new Error('The receiver has not written all of the sample data')
    await sleep(POLL_MS, null, { signal })
  }
}

async function prepare(context: JobContext, endpoint: string, sample: CountedProject) {
  const { postgres, clickhouse, signal } = context
  const { id } = sample
  // The previous round may have stopped halfway. Always starting empty leaves exactly one set of data.
  await removeTelemetry(clickhouse, [id])
  for (const table of [apiKey, deployment, issue]) await postgres.delete(table).where(eq(table.projectId, id))
  const { secret } = await createApiKey(postgres, { projectId: id, name: 'Sample data' })
  const traces = await simulate({ scenario: SCENARIO, endpoint, apiKey: secret, seed: SCENARIO.seed })
  await waitUntilStored(clickhouse, id, traces, signal)
  // Detect now instead of waiting for the next round, so users see every issue the first time they open it
  await groupErrorsOf(context, id)
  await detectIssuesOf(context, sample)
  await postgres.update(project).set({ sample: 'ready' }).where(eq(project.id, id))
}

/** Fills a sample project the user just created, through the receiver like a real app. Failures are retried next round. */
export const prepareSamples = (endpoint: string): Job => ({
  name: 'prepare-samples',
  everyMs: 1_000,
  async run(context) {
    const samples = await context.postgres.query.project.findMany({
      columns: { id: true, healthCheckPaths: true },
      where: { sample: 'preparing' },
    })
    await each(context, samples, {
      work: (sample) => prepare(context, endpoint, sample),
      atOnce: AT_ONCE,
      failure: 'Could not prepare the sample data',
      about: ({ id }) => ({ projectId: id }),
    })
  },
})
