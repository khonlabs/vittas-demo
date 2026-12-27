import {
  checksBefore,
  deploysDuring,
  errorsDuring,
  measureAlert,
  measureDown,
  newErrorsSince,
  startOfMinute,
  trafficDuring,
} from '@vittas/alerts'
import type { AlertEvent, AlertIncident, AlertNotice } from '@vittas/contracts'
import { type AlertPoint, incidentsOf, routeLabel, uptimeReason } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, desc, eq } from 'drizzle-orm'
import { queueDeliveries } from '../deliveries'
import type { Job, JobContext } from '../job'

const { alertIncident, alertNotice, alertRule, project: projects } = schema

const MINUTE = 60_000
/** When the worker was stopped for no longer than this, it still reports what happened meanwhile */
const CATCH_UP_MS = 3 * 60 * MINUTE

type Stores = Pick<JobContext, 'postgres' | 'clickhouse'>

const PROJECT = {
  columns: { id: true, slug: true, name: true, healthCheckPaths: true },
  with: { uptimeChecks: { columns: { id: true, url: true } } },
} as const

const enabledRules = (postgres: Database) =>
  postgres.query.alertRule.findMany({
    where: { enabled: true },
    with: {
      project: PROJECT,
      organization: {
        columns: {},
        // Sample data breaks on purpose, so a rule for all projects would wake up the team for nothing
        with: { projects: { ...PROJECT, where: { sample: { isNull: true } } } },
      },
    },
  })

const latestIncidents = (postgres: Database) =>
  postgres
    .selectDistinctOn([alertIncident.ruleId, alertIncident.projectId, alertIncident.checkId])
    .from(alertIncident)
    .orderBy(
      alertIncident.ruleId,
      alertIncident.projectId,
      alertIncident.checkId,
      desc(alertIncident.startedAt),
    )

/**
 * Every enabled rule in every project it watches. Each project has its own incidents.
 * A rule about uptime watches every address on its own, so one that is already down doesn't hide the next one.
 */
export async function activeWatches(postgres: Database) {
  const [rules, incidents] = await Promise.all([enabledRules(postgres), latestIncidents(postgres)])
  return rules.flatMap(({ project, organization, ...rule }) =>
    (project ? [project] : organization.projects).flatMap(({ uptimeChecks, ...watched }) =>
      (rule.metric === 'down' ? uptimeChecks : [null]).map((check) => ({
        rule,
        project: watched,
        check,
        last: incidents.find(
          ({ ruleId, projectId, checkId }) =>
            ruleId === rule.id && projectId === watched.id && checkId === (check?.id ?? null),
        ),
      })),
    ),
  )
}

type Watch = Awaited<ReturnType<typeof activeWatches>>[number]
type Period = { from: number; to: number }
type SavedIncident = NonNullable<Watch['last']>

const toIncident = ({ startedAt, endedAt, peakValue }: SavedIncident): AlertIncident => ({
  start: startedAt.getTime(),
  end: endedAt?.getTime() ?? null,
  peak: peakValue,
})

/** The first minute not decided yet, so late data never repeats an alert that was already sent */
function undecidedFrom({ rule, last }: Watch) {
  const watching = startOfMinute(rule.watchingSince.getTime())
  // Someone who changes or turns off a rule ends its incident in the middle of a minute
  const decided = last ? startOfMinute((last.endedAt ?? last.startedAt).getTime()) + MINUTE : 0
  return Math.max(watching, decided)
}

async function labelOf({ clickhouse }: Stores, projectId: string, routeId: string) {
  const [route] = await clickhouse.query
    .table('request_stats_1m')
    .select(['method', 'route'])
    .where('project_id', 'eq', projectId)
    .where('route_id', 'eq', routeId)
    .limit(1)
    .execute()
  return route ? routeLabel({ method: route.method, path: route.route }) : routeId
}

/** An address, why it counts as down by its latest failed check, and how the checks before the message went */
async function addressOf(postgres: Database, { id, url }: { id: string; url: string }, to: number) {
  const [failed, checks] = await Promise.all([
    postgres.query.uptimeResult.findFirst({
      where: { checkId: id, up: false },
      orderBy: { checkedAt: 'desc' },
    }),
    checksBefore(postgres, id, to),
  ])
  return { url, reason: failed ? uptimeReason(failed) : 'No answer', checks }
}

/** The new errors of a period, or the ones behind a failure rate */
async function errorsOf(stores: Stores, { rule: { metric, routeId }, project }: Watch, period: Period) {
  switch (metric) {
    case 'newError': {
      const found = await newErrorsSince(stores.postgres, project.id, routeId, period.from)
      const fingerprints = found.flatMap(({ fingerprint, at }) => (at < period.to ? fingerprint : []))
      return errorsDuring(stores, project.id, { ...period, routeId, fingerprints })
    }
    case 'errorRate':
      return errorsDuring(stores, project.id, { ...period, routeId })
    case 'p95':
    case 'down':
      return []
  }
}

async function noticeOf(
  stores: Stores,
  watch: Watch,
  event: AlertEvent,
  incident: AlertIncident,
): Promise<AlertNotice> {
  const { rule, project, check } = watch
  const { name, metric, routeId, threshold, windowMinutes } = rule
  // The period that pushed the value over the limit starts before the moment it went over
  const from = incident.start + MINUTE - windowMinutes * MINUTE
  const period = { from, to: (incident.end ?? Date.now()) + MINUTE }
  const [route, deploys, errors, traffic, address] = await Promise.all([
    routeId && labelOf(stores, project.id, routeId),
    // A new error names the deploy that it is blamed on
    metric === 'newError'
      ? []
      : deploysDuring(stores.postgres, project.id, { from, to: incident.start + MINUTE }),
    errorsOf(stores, watch, period),
    metric === 'p95' || metric === 'errorRate'
      ? trafficDuring(stores, project, rule, incident, period)
      : undefined,
    check ? addressOf(stores.postgres, check, Date.now()) : undefined,
  ])
  return {
    event,
    test: false,
    project: { slug: project.slug, name: project.name },
    rule: { name, metric, routeId, route, threshold, windowMinutes },
    incident,
    deploys,
    errors,
    traffic,
    address,
  }
}

/**
 * New errors never go "back to normal", so the closing message lists only errors added after the first one.
 * Without any, nothing is sent.
 */
async function recoveryOf(stores: Stores, watch: Watch, saved: SavedIncident, incident: AlertIncident) {
  const notice = await noticeOf(stores, watch, 'recovered', incident)
  if (watch.rule.metric !== 'newError') return notice
  const first = await stores.postgres.query.alertNotice.findFirst({
    where: { incidentId: saved.id, event: 'firing' },
  })
  const told = new Set(first?.notice.errors.map((error) => error.fingerprint))
  const errors = notice.errors.filter((error) => !told.has(error.fingerprint))
  return errors.length > 0 ? { ...notice, errors } : null
}

type Change = {
  /** Missing for a new incident */
  id?: string
  incident: AlertIncident
  notice: AlertNotice | null
}

async function changesOf(stores: Stores, watch: Watch, points: AlertPoint[]): Promise<Change[]> {
  const { rule, last } = watch
  const open = last?.endedAt === null ? last : undefined
  const found = incidentsOf(points, rule, open && toIncident(open))
  const changes: Change[] = []
  if (open) {
    const incident = found.shift()!
    const unknown = points.length > CATCH_UP_MS / MINUTE && points.every(({ value }) => value === null)
    // Too few requests to evaluate for a long time. We cannot tell if it recovered, so close it without a recovery message.
    if (unknown)
      changes.push({ id: open.id, incident: { ...incident, end: points.at(-1)!.ts }, notice: null })
    else if (incident.end !== null)
      changes.push({ id: open.id, incident, notice: await recoveryOf(stores, watch, open, incident) })
    else if (incident.peak > open.peakValue) changes.push({ id: open.id, incident, notice: null })
  }
  for (const incident of found)
    changes.push({ incident, notice: await noticeOf(stores, watch, 'firing', incident) })
  return changes
}

/** The incident and its deliveries are saved together, so wherever the worker stops, no incident goes unreported */
const saveChanges = (postgres: Database, { rule, project, check }: Watch, changes: Change[]) =>
  postgres.transaction(async (tx) => {
    // The project was deleted or moved to another organization during the calculation, where nobody asked for this rule
    const [watched] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, project.id), eq(projects.organizationId, rule.organizationId)))
      .for('share')
    if (!watched) return
    const [current] = await tx
      .select({ enabled: alertRule.enabled, watchingSince: alertRule.watchingSince })
      .from(alertRule)
      .where(eq(alertRule.id, rule.id))
      .for('update')
    // The rule was turned off, deleted or changed during the calculation, so this result no longer applies
    if (!current?.enabled || current.watchingSince.getTime() !== rule.watchingSince.getTime()) return
    for (const { id, incident, notice } of changes) {
      const values = {
        startedAt: new Date(incident.start),
        endedAt: incident.end === null ? null : new Date(incident.end),
        peakValue: incident.peak,
      }
      const [saved] = id
        ? await tx.update(alertIncident).set(values).where(eq(alertIncident.id, id)).returning()
        : await tx
            .insert(alertIncident)
            .values({ ruleId: rule.id, projectId: project.id, checkId: check?.id, ...values })
            .returning()
      if (!notice) continue
      const [told] = await tx
        .insert(alertNotice)
        .values({ incidentId: saved!.id, event: notice.event, notice })
        .returning({ id: alertNotice.id })
      await queueDeliveries(tx, { alertNoticeId: told!.id, ruleId: rule.id }, new Date())
    }
  })

export async function evaluateWatch(stores: Stores, watch: Watch, now: number) {
  const { rule, project, check } = watch
  const to = startOfMinute(now)
  const from = Math.max(to - CATCH_UP_MS, undecidedFrom(watch))
  if (from > to) return
  const range = { from, to, stepMinutes: 1 }
  const points = check
    ? ((await measureDown(stores.postgres, project.id, range, check.id)).get(check.id) ?? [])
    : await measureAlert(stores, project, rule, range)
  const changes = await changesOf(stores, watch, points)
  if (changes.length > 0) await saveChanges(stores.postgres, watch, changes)
}

/** Evaluates every enabled rule in every project it watches, then opens or closes incidents and queues the messages */
export const evaluateAlerts: Job = {
  name: 'evaluate-alerts',
  everyMs: 30_000,
  async run({ postgres, clickhouse, log }) {
    const failures: unknown[] = []
    for (const watch of await activeWatches(postgres)) {
      try {
        await evaluateWatch({ postgres, clickhouse }, watch, Date.now())
      } catch (error) {
        // A problem with one rule or project should not stop the others from being evaluated
        log.error('Alert rule evaluation failed', {
          ruleId: watch.rule.id,
          projectId: watch.project.id,
          error,
        })
        failures.push(error)
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, `Could not evaluate ${failures.length} rules`)
  },
}
