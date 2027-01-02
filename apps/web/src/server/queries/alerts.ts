import { isDeepStrictEqual } from 'node:util'
import type { AlertStores } from '@vittas/alerts'
import type { AlertDelivery, AlertInput, AlertRule } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { and, count, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm'
import { NotFoundError } from '../errors'
import type { Transaction } from './accounts'
import { pastOfRule } from './alert-past'
import { toDelivery, WITH_DELIVERIES } from './delivery'
import { checkDestinations, toDestination, WITH_NAME } from './destinations'

const { alertIncident, alertIssue, alertNotice, alertRule, alertRuleDestination, delivery, issue, project } =
  schema

type Project = typeof project.$inferSelect

const DAY = 24 * 60 * 60_000
/** Older ones are not needed to tell whether messages arrive, and a rule about new issues can send hundreds a day */
const RECENT_MESSAGES = 20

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
        with: { check: { columns: { url: true } } },
      },
      notices: {
        where: {
          projectId: project.id,
          OR: [{ incident: { endedAt: { isNull: true } } }, { createdAt: { gte: new Date(now - DAY) } }],
        },
        orderBy: { createdAt: 'desc' },
        limit: RECENT_MESSAGES,
        with: WITH_DELIVERIES,
      },
    },
  })
  return Promise.all(
    rules.map(async ({ id, name, condition, enabled, projectId, ...rule }) => {
      const incidents = rule.incidents.map(({ startedAt, endedAt, peakValue, check }) => ({
        start: startedAt.getTime(),
        end: endedAt?.getTime() ?? null,
        peak: peakValue,
        address: check?.url ?? null,
      }))
      const [delivery = null, ...earlier] = rule.notices.map(({ event, createdAt, deliveries }) => ({
        event,
        at: createdAt.getTime(),
        ...toDelivery(deliveries),
      }))
      return {
        id,
        name,
        condition,
        allProjects: projectId === null,
        destinations: rule.destinations.map(toDestination),
        enabled,
        ...(await pastOfRule(stores, project, { id, condition }, incidents, now)),
        firing: incidents.some(({ end }) => end === null),
        delivery,
        undelivered: undeliveredBefore(delivery, earlier),
      }
    }),
  )
}

/**
 * The number of alerts firing in a project, or only those that say something about one of its environments.
 * Every page shows it in the menu, so this doesn't compute charts.
 */
export async function countFiring(postgres: Database, projectId: string, environment?: string) {
  // None for a rule about all of them together, or about an address
  const watched = sql`${alertRule.condition} ->> 'environment'`
  const [firing] = await postgres
    .select({ count: count() })
    .from(alertIncident)
    .innerJoin(alertRule, eq(alertRule.id, alertIncident.ruleId))
    .where(
      and(
        eq(alertIncident.projectId, projectId),
        isNull(alertIncident.endedAt),
        environment ? or(isNull(watched), eq(watched, environment)) : undefined,
      ),
    )
  return firing!.count
}

/** Everything about a rule in every project it watches, or about a project by every rule */
type Watched = { ruleId: string } | { projectId: string }

const belongsTo = (table: typeof alertIncident | typeof alertNotice, watched: Watched) =>
  'ruleId' in watched ? eq(table.ruleId, watched.ruleId) : eq(table.projectId, watched.projectId)

const unsentAbout = (tx: Transaction, watched: Watched) =>
  and(
    eq(delivery.status, 'pending'),
    inArray(
      delivery.alertNoticeId,
      tx.select({ id: alertNotice.id }).from(alertNotice).where(belongsTo(alertNotice, watched)),
    ),
  )

const untoldAbout = (tx: Transaction, watched: Watched) =>
  and(
    isNull(alertIssue.noticeId),
    'ruleId' in watched
      ? eq(alertIssue.ruleId, watched.ruleId)
      : inArray(
          alertIssue.issueId,
          tx.select({ id: issue.id }).from(issue).where(eq(issue.projectId, watched.projectId)),
        ),
  )

/** What was watched no longer applies, so open incidents end now, and what was not told yet is dropped. */
async function stopWatching(tx: Transaction, watched: Watched) {
  await tx.delete(delivery).where(unsentAbout(tx, watched))
  await tx.delete(alertIssue).where(untoldAbout(tx, watched))
  await tx
    .update(alertIncident)
    .set({ endedAt: new Date() })
    .where(and(belongsTo(alertIncident, watched), isNull(alertIncident.endedAt)))
}

/** Replaces where a rule sends. Messages that still wait for a place that was taken away are dropped. */
async function saveDestinations(tx: Transaction, organizationId: string, ruleId: string, ids: string[]) {
  await checkDestinations(tx, organizationId, ids)
  await tx.delete(alertRuleDestination).where(eq(alertRuleDestination.ruleId, ruleId))
  await tx
    .insert(alertRuleDestination)
    .values([...new Set(ids)].map((destinationId) => ({ ruleId, destinationId })))
  await tx.delete(delivery).where(and(unsentAbout(tx, { ruleId }), notInArray(delivery.destinationId, ids)))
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
    const watchesOther =
      saved.projectId !== changed.projectId || !isDeepStrictEqual(saved.condition, changed.condition)
    await tx
      .update(alertRule)
      .set({ ...changed, ...(watchesOther && { watchingSince: new Date() }) })
      .where(eq(alertRule.id, id))
    if (watchesOther) await stopWatching(tx, { ruleId: id })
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
