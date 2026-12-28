import { type ClickHouse, type DeployTarget, instant, rawAs } from '@vittas/clickhouse'
import type { Deploy } from '@vittas/contracts'
import {
  lastDeployThatRan,
  type SeenVersion,
  SETTLED_MS,
  takeoverFrom,
  type VersionMinute,
} from '@vittas/core'

const MINUTE = 60_000
/** Looking further back would read more every time, for a rollback that is no news anymore */
const DAY = 24 * 60 * MINUTE

export type FoundDeploy = DeployTarget & Pick<Deploy, 'ts'>

/** Requests per minute of every version of a service */
async function versionsByMinute(
  { query }: ClickHouse,
  projectId: string,
  { service, environment }: DeployTarget,
  since: number,
): Promise<VersionMinute[]> {
  const rows = await query
    .table('request_stats_1m')
    .select([
      rawAs<number, 'at'>('toUnixTimestamp(minute)', 'at'),
      'service_version',
      rawAs<number, 'total'>('sum(requests)', 'total'),
    ])
    .where('project_id', 'eq', projectId)
    // The minute that `since` falls in started before it
    .where('minute', 'gt', instant(since - MINUTE))
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .where('service_version', 'neq', '')
    .groupBy(['at', 'service_version'])
    .orderBy('at')
    .execute()
  return rows.map(({ at, service_version, total }) => ({
    minute: at * 1000,
    version: service_version,
    requests: total,
  }))
}

type Break = { from: number; to: number }

/**
 * The first request of a version after a break. Null when a process that ran before the break still answers, so nobody
 * deployed anything. The version was only quiet, such as in a canary release with few clients, or when two installations
 * send the same names.
 */
async function firstRequestAfter(
  { query }: ClickHouse,
  projectId: string,
  { service, environment, version }: DeployTarget,
  { from, to }: Break,
) {
  const time = 'toUnixTimestamp64Milli(start_time)'
  const processes = await query
    .table('requests')
    .select([
      'instance',
      'service_version',
      rawAs<boolean, 'ran_before'>(`min(${time}) < ${from}`, 'ran_before'),
      rawAs<number | null, 'back_at'>(`minOrNullIf(${time}, ${time} >= ${to})`, 'back_at'),
    ])
    .where('project_id', 'eq', projectId)
    .where('start_time', 'gte', instant(from - DAY))
    .where('service', 'eq', service)
    .where('environment', 'eq', environment)
    .groupBy(['instance', 'service_version'])
    .execute()
  const others = processes.filter((process) => process.service_version !== version)
  // A name that every version uses, such as one that people gave to the machine, does not tell processes apart
  const shared = new Set(['', ...others.map(({ instance }) => instance)])
  const back = processes.filter((process) => process.service_version === version && process.back_at)
  if (back.some(({ instance, ran_before }) => ran_before && !shared.has(instance))) return null
  return back.length > 0 ? Math.min(...back.map(({ back_at }) => back_at!)) : null
}

/** The deploy of an older version that runs again, after the one deployed last had replaced it */
export async function rollbackOf(
  clickhouse: ClickHouse,
  projectId: string,
  seen: SeenVersion[],
  recorded: FoundDeploy[],
): Promise<FoundDeploy[]> {
  const deployed = lastDeployThatRan(recorded, seen)
  const stoppedAt = seen.find(({ version }) => version === deployed?.version)?.lastSeen
  if (!deployed || !stoppedAt) return []
  const silence = Math.max(...seen.map(({ lastSeen }) => lastSeen)) - stoppedAt
  if (silence < SETTLED_MS || silence > DAY) return []

  const since = Math.max(deployed.ts, stoppedAt - DAY)
  const takeover = takeoverFrom(
    deployed.version,
    await versionsByMinute(clickhouse, projectId, deployed, since),
  )
  if (!takeover) return []
  const { version, before } = takeover
  const target = { service: deployed.service, environment: deployed.environment, version }
  const ts = await firstRequestAfter(clickhouse, projectId, target, {
    from: before.from,
    to: before.to + MINUTE,
  })
  return ts === null ? [] : [{ ...target, ts }]
}
