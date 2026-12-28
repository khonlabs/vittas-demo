import { type ClickHouse, seenVersions } from '@vittas/clickhouse'
import type { ReportDeployInput } from '@vittas/contracts'
import { isAt, sameDeploy } from '@vittas/core'
import { changeDeploys, type Database, schema } from '@vittas/postgres'
import { UNNAMED_ENVIRONMENT } from '@vittas/semantics'
import { eq } from 'drizzle-orm'
import { HTTPError } from 'elysia'

const { deployment } = schema

/** A service that sent nothing from an environment for this long has left it, such as one that got another name */
const LEFT_AFTER_MS = 7 * 24 * 60 * 60_000

class EnvironmentNeeded extends HTTPError.id('environment-needed', 422) {}

type Stores = { postgres: Database; clickhouse: ClickHouse }

/** Where a service runs, for a report that does not say it. CI of a small team often does not know the name that the app sends. */
async function environmentOf({ clickhouse }: Stores, projectId: string, service: string) {
  const seen = (await seenVersions(clickhouse, projectId)).filter((version) => version.service === service)
  const latest = Math.max(...seen.map(({ lastSeen }) => lastSeen))
  const current = seen.filter(({ lastSeen }) => lastSeen > latest - LEFT_AFTER_MS)
  const environments = [...new Set(current.map(({ environment }) => environment))]
  if (environments.length === 1) return environments[0]!
  // The app does not name it either
  if (environments.length === 0 || environments.includes(UNNAMED_ENVIRONMENT)) return UNNAMED_ENVIRONMENT
  throw new EnvironmentNeeded(
    `${service} runs in ${environments.toSorted().join(' and ')}. Say in "environment" which one this deploy is for.`,
  )
}

/** Adds a deploy, or the details from CI to one that the worker has already seen in the requests */
export async function reportDeploy(stores: Stores, projectId: string, input: ReportDeployInput) {
  const { service, version, commit, message, author, filesChanged } = input
  const environment = input.environment ?? (await environmentOf(stores, projectId, service))
  const deployedAt = input.deployedAt ? new Date(input.deployedAt) : new Date()
  const details = {
    source: 'reported' as const,
    commitSha: commit ?? null,
    message: message ?? null,
    author: author ?? null,
    filesChanged,
  }
  await changeDeploys(stores.postgres, projectId, async (tx, recorded) => {
    const known = sameDeploy(recorded.filter(isAt({ service, environment })), {
      version,
      ts: deployedAt.getTime(),
    })
    if (known)
      await tx
        .update(deployment)
        // The first request says better when it went live than the moment of a report
        .set({ ...details, ...(input.deployedAt && { deployedAt }) })
        .where(eq(deployment.id, known.id))
    else
      await tx.insert(deployment).values({ projectId, service, environment, version, deployedAt, ...details })
  })
}
