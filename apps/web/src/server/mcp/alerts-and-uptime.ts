import type { LevelNotice, Situation } from '@vittas/contracts'
import type { Window } from '@vittas/core'
import type { Database } from '@vittas/postgres'
import { listUptime } from '../queries/uptime'

/** People can put a key in the address of a check, and what an assistant reads goes to another company */
function withoutQuery(address: string) {
  const { origin, pathname } = new URL(address)
  return `${origin}${pathname}`
}

/** How a project is doing, without the routes that the answer around it already has */
export function shortSituationOf(situation: Situation) {
  switch (situation.kind) {
    case 'down':
      return {
        ...situation,
        addresses: situation.addresses.map(({ url, since }) => ({ url: withoutQuery(url), since })),
      }
    case 'regressed':
      return { kind: situation.kind }
    default:
      return situation
  }
}

/** The facts of a message, without what the alert around it already says */
function factsOf({ rule, deploys, errors, traffic, address }: LevelNotice) {
  return {
    condition: { ...rule.condition, route: rule.route },
    deploys: deploys.map(({ id, service, environment, version, ts }) => ({
      id,
      service,
      environment,
      version,
      ts,
    })),
    errors: errors.map(({ fingerprint, title, service, environment, route, count }) => ({
      fingerprint,
      title,
      service,
      environment,
      route,
      count,
    })),
    ...(traffic && {
      requests: traffic.requests,
      affected: traffic.affected,
      routes: traffic.routes.map(({ id, ...route }) => ({ routeId: id, ...route })),
    }),
    ...(address && { address: withoutQuery(address.url), reason: address.reason }),
  }
}

/** The times in a period when a rule about a level went off in a project, newest first, with the facts of its message */
export async function alertsOf(postgres: Database, projectId: string, { from, to }: Window, limit: number) {
  const incidents = await postgres.query.alertIncident.findMany({
    where: {
      projectId,
      startedAt: { lt: new Date(to) },
      OR: [{ endedAt: { isNull: true } }, { endedAt: { gte: new Date(from) } }],
    },
    orderBy: { startedAt: 'desc' },
    limit,
    with: {
      rule: { columns: { name: true } },
      notices: { columns: { notice: true }, where: { event: 'firing' } },
    },
  })
  return incidents.map(({ rule, startedAt, endedAt, peakValue, notices: [message] }) => ({
    rule: rule.name,
    startedAt: startedAt.getTime(),
    endedAt: endedAt?.getTime() ?? null,
    peak: peakValue,
    ...(message?.notice.event === 'firing' && factsOf(message.notice)),
  }))
}

/** The addresses that Vittas checks, with only the parts of the last 24 hours in which one failed */
export async function uptimeOf(postgres: Database, projectId: string) {
  const checks = await listUptime(postgres, projectId)
  return checks.map(({ id, url, slots, ...check }) => ({
    url: withoutQuery(url),
    ...check,
    failures: slots
      .filter(({ failed }) => failed > 0)
      .map(({ ts, checks, failed }) => ({ ts, checks, failed })),
  }))
}
