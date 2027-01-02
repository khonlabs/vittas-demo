import { type ClickHouse, instant } from '@vittas/clickhouse'
import type { Deploy } from '@vittas/contracts'
import { deployAt, isSoonAfterDeploy, judgeErrors, type Share } from '@vittas/core'

const DAY = 24 * 60 * 60_000

export type Appearance = {
  at: number
  /** Empty when the app does not send `service.version` */
  version: string
  /** Since when the system has been watching without seeing this problem */
  absentSince: number
}

/** How many requests on the new version had the problem, before it was first seen and from then on */
export type Shares = { atFirst: Share; since: Share }

/** A deploy that a problem may come from, and since when the problem had been absent on the version before it */
export type Candidate = { deploy: Deploy; quietSince: number }

/** The deploy that this problem may come from. `deploys` are from the same service and environment, the latest first. */
export function candidateOf({ at, version, absentSince }: Appearance, deploys: Deploy[]): Candidate | null {
  const deploy = deployAt(deploys, { version, ts: at })
  if (!deploy || at - deploy.ts > DAY) return null
  const previous = deploys.find(({ ts }) => ts < deploy.ts)
  const quietSince = Math.max(absentSince, previous?.ts ?? absentSince)
  return quietSince < deploy.ts ? { deploy, quietSince } : null
}

/** The first requests on the new version were fine, too many of them to be luck. So something else started the problem later. */
export const cameLater = ({ atFirst, since }: Shares) => judgeErrors(atFirst, since) === 'more'

/** Requests that certainly ran on the deployed version. An app that sends no version has none. */
export const requestsOn = (
  { query }: ClickHouse,
  projectId: string,
  { service, environment, version, ts }: Deploy,
) =>
  query
    .table('requests')
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(ts))
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .where('service_version', 'eq', version)

/**
 * The deploy that probably caused a problem that is not an error, such as a repeated query. It has to start soon after it,
 * see `isSoonAfterDeploy`. `sharesOf` is only read for the one deploy it may come from.
 */
export async function suspectDeployOf(
  appearance: Appearance,
  deploys: Deploy[],
  sharesOf: (deploy: Deploy) => Promise<Shares>,
): Promise<Deploy | null> {
  const candidate = candidateOf(appearance, deploys)
  if (!candidate) return null
  const { deploy, quietSince } = candidate
  // CI may report after the new version has started taking requests
  const quiet = { before: deploy.ts - quietSince, after: Math.max(0, appearance.at - deploy.ts) }
  return isSoonAfterDeploy(quiet) && !cameLater(await sharesOf(deploy)) ? deploy : null
}
