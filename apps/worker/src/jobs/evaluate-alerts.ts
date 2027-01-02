import {
  checksBefore,
  deploysDuring,
  errorsDuring,
  latestMinute,
  measureDown,
  measureTraffic,
  type Moments,
  startOfMinute,
  trafficOf,
} from '@vittas/alerts'
import type { AlertIncident, LevelCondition, LevelNotice, TrafficCondition } from '@vittas/contracts'
import { type AlertPoint, incidentsOf, uptimeReason } from '@vittas/core'
import { type Database, schema, type Transaction } from '@vittas/postgres'
import { desc, eq } from 'drizzle-orm'
import { saveNotice, stillWatches } from '../alert-notices'
import { each } from '../each'
import type { Job, JobContext } from '../job'
import { routeLabelsOf } from '../route-labels'

const { alertIncident } = schema

const MINUTE = 60_000
/** When the worker was stopped for no longer than this, it still reports what happened meanwhile */
const CATCH_UP_MS = 3 * 60 * MINUTE
/** An address has no window. A deploy this long before it went down may be why. */
const DEPLOYED_BEFORE_MINUTES = 15
const AT_ONCE = 4

type Stores = Pick<JobContext, 'postgres' | 'clickhouse'>

const allProjects = (postgres: Database) =>
  postgres.query.project.findMany({
    columns: { id: true, organizationId: true, sample: true, slug: true, name: true, healthCheckPaths: true },
    with: { uptimeChecks: { columns: { id: true, url: true } } },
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
 * Every enabled rule about a level, in every project it watches. Each project has its own incidents.
 * A rule about uptime watches every address on its own, so one that is already down doesn't hide the next one.
 */
export async function activeWatches(postgres: Database) {
  const [rules, projects, incidents] = await Promise.all([
    postgres.query.alertRule.findMany({ where: { enabled: true } }),
    allProjects(postgres),
    latestIncidents(postgres),
  ])
  const projectsOf = Map.groupBy(projects, ({ organizationId }) => organizationId)
  const incidentsOfRule = Map.groupBy(incidents, ({ ruleId }) => ruleId)
  return rules.flatMap(({ condition, ...rule }) => {
    if (condition.metric === 'newIssue') return []
    return (projectsOf.get(rule.organizationId) ?? [])
      .filter(({ id, sample }) =>
        // Sample data breaks on purpose, so a rule for all projects would wake up the team for nothing
        rule.projectId === null ? sample === null : id === rule.projectId,
      )
      .flatMap(({ uptimeChecks, ...project }) =>
        (condition.metric === 'down' ? uptimeChecks : [null]).map((check) => ({
          rule,
          condition,
          project,
          check,
          last: incidentsOfRule
            .get(rule.id)
            ?.find(({ projectId, checkId }) => projectId === project.id && checkId === (check?.id ?? null)),
        })),
      )
  })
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

/** From the start of the window that was the first above the limit, until the last minute that the rule looked at */
function periodOf(condition: LevelCondition, { start, end }: AlertIncident, evaluated: number): Period {
  const windowMinutes = condition.metric === 'down' ? DEPLOYED_BEFORE_MINUTES : condition.windowMinutes
  return { from: start + MINUTE - windowMinutes * MINUTE, to: (end ?? evaluated) + MINUTE }
}

/** Which requests it is about, and the errors behind a failure rate */
async function requestsOf(
  stores: Stores,
  project: Watch['project'],
  condition: TrafficCondition,
  incident: AlertIncident,
  evaluated: number,
) {
  const { metric, environment, routeId } = condition
  const period = periodOf(condition, incident, evaluated)
  const [labels, traffic, errors] = await Promise.all([
    routeLabelsOf(stores.clickhouse, project.id, routeId ? [routeId] : []),
    trafficOf(stores, project, condition, incident, { now: evaluated, ...period }),
    metric === 'errorRate' ? errorsDuring(stores, project.id, { ...period, environment, routeId }) : [],
  ])
  return { route: routeId && (labels.get(routeId) ?? routeId), traffic, errors }
}

async function noticeOf(
  stores: Stores,
  { rule, condition, project, check }: Watch,
  event: LevelNotice['event'],
  incident: AlertIncident,
  evaluated: number,
): Promise<LevelNotice> {
  const [{ route, ...requests }, deploys, address] = await Promise.all([
    condition.metric === 'down'
      ? { route: null, errors: [] }
      : requestsOf(stores, project, condition, incident, evaluated),
    deploysDuring(stores.postgres, project.id, {
      environment: condition.metric === 'down' ? null : condition.environment,
      from: periodOf(condition, incident, evaluated).from,
      to: incident.start + MINUTE,
    }),
    check ? addressOf(stores.postgres, check, evaluated + MINUTE) : undefined,
  ])
  return {
    event,
    test: false,
    project: { slug: project.slug, name: project.name },
    rule: { name: rule.name, route, condition },
    incident,
    deploys,
    ...requests,
    address,
  }
}

type Change = {
  /** Missing for a new incident */
  id?: string
  incident: AlertIncident
  notice: LevelNotice | null
}

async function changesOf(stores: Stores, watch: Watch, points: AlertPoint[]): Promise<Change[]> {
  const { last } = watch
  const evaluated = points.at(-1)!.ts
  const open = last?.endedAt === null ? last : undefined
  const found = incidentsOf(points, open && toIncident(open))
  const changes: Change[] = []
  if (open) {
    const incident = found.shift()!
    const unknown = points.length > CATCH_UP_MS / MINUTE && points.every(({ reading }) => reading === null)
    // No requests for a long time. We cannot tell if it recovered, so close it without a recovery message.
    if (unknown) changes.push({ id: open.id, incident: { ...incident, end: evaluated }, notice: null })
    else if (incident.end !== null)
      changes.push({
        id: open.id,
        incident,
        notice: await noticeOf(stores, watch, 'recovered', incident, evaluated),
      })
    else if (incident.peak > open.peakValue) changes.push({ id: open.id, incident, notice: null })
  }
  for (const incident of found)
    changes.push({ incident, notice: await noticeOf(stores, watch, 'firing', incident, evaluated) })
  return changes
}

/** False when another worker decided meanwhile, such as the one before an update that has not stopped yet */
async function isStillLast(tx: Transaction, { rule, project, check, last }: Watch) {
  const latest = await tx.query.alertIncident.findFirst({
    where: { ruleId: rule.id, projectId: project.id, checkId: check ? check.id : { isNull: true } },
    orderBy: { startedAt: 'desc' },
  })
  return latest?.id === last?.id && latest?.endedAt?.getTime() === last?.endedAt?.getTime()
}

/** The incident and its deliveries are saved together, so wherever the worker stops, no incident goes unreported */
const saveChanges = (postgres: Database, watch: Watch, changes: Change[]) =>
  postgres.transaction(async (tx) => {
    const { rule, project, check } = watch
    if (!(await stillWatches(tx, rule, project.id)) || !(await isStillLast(tx, watch))) return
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
      if (notice)
        await saveNotice(tx, { ruleId: rule.id, projectId: project.id, incidentId: saved!.id, notice })
    }
  })

const measure = async (stores: Stores, { condition, project, check }: Watch, range: Moments) =>
  condition.metric === 'down'
    ? ((await measureDown(stores, project.id, range, check!.id)).get(check!.id) ?? [])
    : measureTraffic(stores, project, condition, range)

export async function evaluateWatch(stores: Stores, watch: Watch, now: number) {
  const to = latestMinute(watch.condition, now)
  const from = Math.max(to - CATCH_UP_MS, undecidedFrom(watch))
  if (from > to) return
  const points = await measure(stores, watch, { from, to, stepMinutes: 1 })
  if (points.length === 0) return
  const changes = await changesOf(stores, watch, points)
  if (changes.length > 0) await saveChanges(stores.postgres, watch, changes)
}

/** Evaluates every rule about a level in every project it watches, then opens or closes incidents and queues the messages */
export const evaluateAlerts: Job = {
  name: 'evaluate-alerts',
  everyMs: 30_000,
  async run(context) {
    await each(context, await activeWatches(context.postgres), {
      work: (watch) => evaluateWatch(context, watch, Date.now()),
      atOnce: AT_ONCE,
      failure: 'Alert rule evaluation failed',
      about: ({ rule, project }) => ({ ruleId: rule.id, projectId: project.id }),
    })
  },
}
