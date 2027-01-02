import { type AlertStores, measureAlert, measureDown, startOfMinute } from '@vittas/alerts'
import type { CountedProject } from '@vittas/clickhouse'
import type { AlertCondition, AlertDelivery, AlertInput, AlertPreview, AlertRule } from '@vittas/contracts'
import { incidentsOf } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, inArray, isNull, notInArray, or } from 'drizzle-orm'
import { NotFoundError } from '../errors'
import type { Transaction } from './accounts'
import { toDelivery, WITH_DELIVERIES } from './delivery'
import { checkDestinations, toDestination, WITH_NAME } from './destinations'

const { alertIncident, alertNotice, alertRule, alertRuleDestination, delivery, project } = schema

type Project = typeof project.$inferSelect

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** How many minutes there are between two points of the chart */
function chartStep({ metric, windowMinutes }: AlertCondition) {
  switch (metric) {
    case 'newError':
      return windowMinutes
    case 'down':
      // An address can be down for a single minute, and the incident below the chart says so
      return 1
    default:
      // Fine enough to show when the limit was passed, without working out every minute of every rule
      return 5
  }
}

type Chart = Pick<AlertRule, 'current' | 'series'>

/**
 * The values of the last 24 hours, and the latest one.
 * Points sit on clock times, so the line doesn't shift on every refresh.
 */
async function chartOf(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  now: number,
): Promise<Chart> {
  const { metric } = condition
  const stepMinutes = chartStep(condition)
  const stepMs = stepMinutes * MINUTE
  const lastStep = Math.floor(now / stepMs) * stepMs
  // New errors are in buckets that don't overlap, so measure at the end of each but report its start
  const shift = metric === 'newError' ? stepMs - MINUTE : 0
  const to = startOfMinute(now)
  const [points, [latest]] = await Promise.all([
    measureAlert(stores, project, condition, {
      from: lastStep + shift - DAY + (metric === 'newError' ? stepMs : 0),
      to: lastStep + shift,
      stepMinutes,
    }),
    measureAlert(stores, project, condition, { from: to, to, stepMinutes: 1 }),
  ])
  const series = points.map(({ ts, value }) => ({ ts: ts - shift, value }))
  if (metric !== 'newError' && to > lastStep) series.push(latest!)
  return { current: latest!.value, series }
}

/** The incidents of the last 24 hours, newest first. Every address that was down has its own, as in the worker. */
async function pastIncidents(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  to: number,
) {
  const range = { from: to - DAY, to, stepMinutes: 1 }
  const watched =
    condition.metric === 'down'
      ? [...(await measureDown(stores.postgres, project.id, range)).values()]
      : [await measureAlert(stores, project, condition, range)]
  return watched.flatMap((points) => incidentsOf(points, condition)).sort((a, b) => b.start - a.start)
}

/** What this rule would have done over the last 24 hours, evaluated every minute with the worker's own logic. */
export async function previewAlert(
  stores: AlertStores,
  project: CountedProject,
  condition: AlertCondition,
  now = Date.now(),
): Promise<AlertPreview> {
  const [chart, incidents] = await Promise.all([
    chartOf(stores, project, condition, now),
    pastIncidents(stores, project, condition, startOfMinute(now)),
  ])
  return { condition, ...chart, incidents, firing: incidents.some(({ end }) => end === null) }
}

/** The latest of these messages that didn't arrive for another reason than `latest`, so the same problem isn't told twice */
const undeliveredBefore = (latest: AlertDelivery | null, earlier: AlertDelivery[]) =>
  earlier
    .map((message) => ({
      ...message,
      problems: message.problems.filter(
        ({ to, error }) => !latest?.problems.some((known) => known.to === to && known.error === error),
      ),
    }))
    .find(({ problems }) => problems.length > 0) ?? null

/**
 * The rules that watch a project, newest first, with its past values and the incidents that were really alerted.
 * A rule for all projects leaves out sample data, see `activeWatches` in the worker.
 */
export async function listAlerts(
  stores: AlertStores,
  project: Project,
  now = Date.now(),
): Promise<AlertRule[]> {
  const rules = await stores.postgres.query.alertRule.findMany({
    where: {
      organizationId: project.organizationId,
      OR: [{ projectId: project.id }, ...(project.sample ? [] : [{ projectId: { isNull: true as const } }])],
    },
    orderBy: { createdAt: 'desc' },
    with: {
      destinations: { ...WITH_NAME, orderBy: { kind: 'asc', createdAt: 'asc' } },
      incidents: {
        where: {
          projectId: project.id,
          OR: [{ endedAt: { isNull: true } }, { endedAt: { gte: new Date(now - DAY) } }],
        },
        orderBy: { startedAt: 'desc' },
        with: { notices: { with: WITH_DELIVERIES } },
      },
    },
  })
  return Promise.all(
    rules.map(
      async ({ id, name, metric, environment, routeId, threshold, windowMinutes, enabled, ...rule }) => {
        const condition = { metric, environment, routeId, threshold, windowMinutes }
        const [delivery = null, ...earlier] = rule.incidents
          .flatMap((incident) => incident.notices)
          .map(({ event, createdAt, deliveries }) => ({
            event,
            at: createdAt.getTime(),
            ...toDelivery(deliveries),
          }))
          .sort((a, b) => b.at - a.at)
        return {
          id,
          name,
          ...condition,
          allProjects: rule.projectId === null,
          destinations: rule.destinations.map(toDestination),
          enabled,
          ...(await chartOf(stores, project, condition, now)),
          firing: rule.incidents.some((incident) => incident.endedAt === null),
          incidents: rule.incidents.map(({ startedAt, endedAt, peakValue }) => ({
            start: startedAt.getTime(),
            end: endedAt?.getTime() ?? null,
            peak: peakValue,
          })),
          delivery,
          undelivered: undeliveredBefore(delivery, earlier),
        }
      },
    ),
  )
}

/** The number of rules firing in a project. Every page shows it in the menu, so this doesn't compute charts. */
export const countFiring = (postgres: Database, projectId: string) =>
  postgres.$count(alertIncident, and(eq(alertIncident.projectId, projectId), isNull(alertIncident.endedAt)))

/** The incidents of a rule in every project it watches, or everything that happened in one project. */
type Incidents = { ruleId: string } | { projectId: string }

const isOneOf = (incidents: Incidents) =>
  'ruleId' in incidents
    ? eq(alertIncident.ruleId, incidents.ruleId)
    : eq(alertIncident.projectId, incidents.projectId)

const waitingFor = (tx: Transaction, incidents: Incidents) =>
  and(
    eq(delivery.status, 'pending'),
    inArray(
      delivery.alertNoticeId,
      tx
        .select({ id: alertNotice.id })
        .from(alertNotice)
        .innerJoin(alertIncident, eq(alertIncident.id, alertNotice.incidentId))
        .where(isOneOf(incidents)),
    ),
  )

/** What was watched no longer applies, so open incidents end now and unsent messages are dropped. */
async function stopWatching(tx: Transaction, incidents: Incidents) {
  await tx.delete(delivery).where(waitingFor(tx, incidents))
  await tx
    .update(alertIncident)
    .set({ endedAt: new Date() })
    .where(and(isOneOf(incidents), isNull(alertIncident.endedAt)))
}

/** Replaces where a rule sends. Messages that still wait for a place that was taken away are dropped. */
async function saveDestinations(tx: Transaction, organizationId: string, ruleId: string, ids: string[]) {
  await checkDestinations(tx, organizationId, ids)
  await tx.delete(alertRuleDestination).where(eq(alertRuleDestination.ruleId, ruleId))
  await tx
    .insert(alertRuleDestination)
    .values([...new Set(ids)].map((destinationId) => ({ ruleId, destinationId })))
  await tx.delete(delivery).where(and(waitingFor(tx, { ruleId }), notInArray(delivery.destinationId, ids)))
}

/** Keeps the project in its organization until the rule is saved. `moveAlerts` takes along every rule that is saved by then. */
async function holdInPlace(tx: Transaction, { id, organizationId }: Project) {
  const [held] = await tx
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.id, id), eq(project.organizationId, organizationId)))
    .for('share')
  if (!held) throw new NotFoundError()
}

export const createAlert = (
  postgres: Database,
  watched: Project,
  userId: string,
  { allProjects, destinations, ...input }: AlertInput,
) =>
  postgres.transaction(async (tx) => {
    await holdInPlace(tx, watched)
    const { organizationId } = watched
    const projectId = allProjects ? null : watched.id
    const [created] = await tx
      .insert(alertRule)
      .values({ ...input, organizationId, projectId, createdBy: userId })
      .returning({ id: alertRule.id })
    await saveDestinations(tx, organizationId, created!.id, destinations)
  })

/** A rule can be changed from every project it watches, but not from another one. */
const watches = ({ id: projectId, organizationId }: Project, id: string) =>
  and(
    eq(alertRule.id, id),
    eq(alertRule.organizationId, organizationId),
    or(isNull(alertRule.projectId), eq(alertRule.projectId, projectId)),
  )

/** Turns a rule on or off, in every project it watches. */
export const setAlertEnabled = (postgres: Database, project: Project, id: string, enabled: boolean) =>
  postgres.transaction(async (tx) => {
    const [rule] = await tx
      .update(alertRule)
      .set({ enabled, ...(enabled && { watchingSince: new Date() }) })
      .where(watches(project, id))
      .returning({ id: alertRule.id })
    if (!rule) throw new NotFoundError()
    if (!enabled) await stopWatching(tx, { ruleId: id })
  })

const CONDITION = ['projectId', 'metric', 'environment', 'routeId', 'threshold', 'windowMinutes'] as const

/** Updates a rule. Another condition or project starts watching over. The name and destinations can change without disturbing an open incident. */
export const updateAlert = (
  postgres: Database,
  watched: Project,
  id: string,
  { allProjects, destinations, ...input }: AlertInput,
) =>
  postgres.transaction(async (tx) => {
    await holdInPlace(tx, watched)
    const [saved] = await tx.select().from(alertRule).where(watches(watched, id)).for('update')
    if (!saved) throw new NotFoundError()
    const changed = { ...input, projectId: allProjects ? null : watched.id }
    const conditionChanged = CONDITION.some((key) => saved[key] !== changed[key])
    await tx
      .update(alertRule)
      .set({ ...changed, ...(conditionChanged && { watchingSince: new Date() }) })
      .where(eq(alertRule.id, id))
    if (conditionChanged) await stopWatching(tx, { ruleId: id })
    await saveDestinations(tx, watched.organizationId, id, destinations)
  })

export async function deleteAlert(postgres: Database, project: Project, id: string) {
  const [deleted] = await postgres
    .delete(alertRule)
    .where(watches(project, id))
    .returning({ id: alertRule.id })
  if (!deleted) throw new NotFoundError()
}

/**
 * Takes the rules of a project along when it moves to another organization. The places they sent to belong to the old team,
 * so from now on they send to everyone in the new one. Watching starts over, because the new team has not heard of anything yet.
 */
export async function moveAlerts(tx: Transaction, projectId: string, to: string) {
  await stopWatching(tx, { projectId })
  const everyone = await tx.query.destination.findFirst({
    where: { organizationId: to, kind: 'everyone' },
    columns: { id: true },
  })
  const moved = await tx
    .update(alertRule)
    .set({ organizationId: to, watchingSince: new Date() })
    .where(eq(alertRule.projectId, projectId))
    .returning({ ruleId: alertRule.id })
  if (moved.length === 0) return
  await tx.delete(alertRuleDestination).where(
    inArray(
      alertRuleDestination.ruleId,
      moved.map(({ ruleId }) => ruleId),
    ),
  )
  await tx
    .insert(alertRuleDestination)
    .values(moved.map(({ ruleId }) => ({ ruleId, destinationId: everyone!.id })))
}
