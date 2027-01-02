import {
  compareDeploy,
  healthCheckIdsOf,
  type RouteImpact,
  sampleRunning,
  seenVersions,
} from '@vittas/clickhouse'
import type { Deploy, Evidence } from '@vittas/contracts'
import {
  COMPARE_MS,
  isAt,
  isFailingOver,
  isSpeedBack,
  isWorse,
  judgeErrors,
  judgeLatency,
  ms,
  numbered,
  percent,
  routeLabel,
  runningVersion,
  type Sample,
  type SeenVersion,
  shortHash,
  WARM_UP_MS,
} from '@vittas/core'
import { newCauses, slowerStep } from './culprit'
import { type DetectContext, type Detected, type Finding, type Window } from './finding'

const DAY = 24 * 60 * 60_000

type RegressionContext = DetectContext & {
  /** Every version that sent a request */
  seen: SeenVersion[]
  /** Routes that count as health checks */
  healthChecks: ReadonlySet<string>
}
const KINDS = ['latency_regression', 'error_rate_regression'] as const satisfies Finding['kind'][]
type Kind = (typeof KINDS)[number]
/** One route that got worse while a deployed version was running */
type Subject = {
  deploy: Deploy
  impact: RouteImpact
  /** Whether it started with the deploy. Otherwise the first requests on the new version were still fine. */
  isCaused: boolean
}
type Regression = Subject & {
  kind: Kind
  /** How strongly the deploy is tied to the service. Decides between services deployed close together. */
  blame: number
  title: string
  evidence: Evidence[]
  lastSeen: number
}

type Judge = (impact: RouteImpact, now: Sample) => boolean

const STILL_WORSE: Record<Kind, Judge> = {
  latency_regression: ({ samples, swings }, now) =>
    judgeLatency(samples.before, now, { swings, settled: null }) === 'slower',
  error_rate_regression: ({ samples }, now) => judgeErrors(samples.before, now) === 'more',
}

const IS_OVER: Record<Kind, Judge> = {
  latency_regression: ({ samples, swings }, now) => isSpeedBack(samples.before, now, swings),
  error_rate_regression: ({ samples }, now) => isFailingOver(samples.before, samples.after, now),
}

const fingerprintOf = (kind: Kind, { deploy, impact, isCaused }: Subject) =>
  shortHash([kind, deploy.id, impact.routeId, ...(isCaused ? [] : ['later'])])

async function slower(context: DetectContext, { deploy, impact, isCaused }: Subject) {
  const step = await slowerStep({ ...context, deploy, impact })
  const { before, after, topLayer } = impact
  const sampleSize = { before: before.count, after: after.count }
  return {
    kind: 'latency_regression' as const,
    // The detector of slow external services says this better
    isCovered: topLayer === 'external' && (after.layers.external ?? 0) >= context.slowMs,
    blame: impact.ownDelta,
    title: `${routeLabel(impact)} slowed from ${ms(before.p95)} to ${ms(after.p95)}`,
    evidence: numbered([
      ...(isCaused ? [{ type: 'deployment' as const, deploy }] : []),
      {
        type: 'metric',
        metric: 'p95',
        label: routeLabel(impact),
        unit: 'ms',
        before: before.p95,
        after: after.p95,
        sampleSize,
      },
      {
        type: 'metric',
        metric: 'layer_time',
        label: topLayer,
        unit: 'ms',
        before: before.layers[topLayer] ?? 0,
        after: after.layers[topLayer] ?? 0,
        sampleSize,
      },
      ...(step ? [step] : []),
    ]),
  }
}

async function failing(context: DetectContext, { deploy, impact, isCaused }: Subject) {
  const causes = await newCauses({ ...context, deploy, impact })
  const { before, after } = impact
  const own = causes.filter((cause) => cause.service === deploy.service)
  return {
    kind: 'error_rate_regression' as const,
    // Every error is an issue of its own
    isCovered: causes.length > 0,
    blame: own.reduce((sum, cause) => sum + cause.evidence.count, 0),
    title: `${routeLabel(impact)} failures rose from ${percent(before.errorRate)} to ${percent(after.errorRate)}`,
    evidence: numbered([
      ...(isCaused ? [{ type: 'deployment' as const, deploy }] : []),
      {
        type: 'metric',
        metric: 'error_rate',
        label: routeLabel(impact),
        unit: 'ratio',
        before: before.errorRate,
        after: after.errorRate,
        sampleSize: { before: before.count, after: after.count },
      },
      ...causes.map((cause) => cause.evidence),
    ]),
  }
}

/** Only the last deploy before a change can tell that it came later. For an earlier one it may be the effect of the next deploy. */
const isLastBefore = (at: number, deploy: Deploy, deploys: Deploy[]) =>
  !deploys.some(
    ({ environment, ts }) => environment === deploy.environment && ts > deploy.ts && ts < at + WARM_UP_MS,
  )

function subjectsOf(impact: RouteImpact, deploy: Deploy, deploys: Deploy[]): Subject[] {
  const { later } = impact
  const subjects = [{ deploy, impact, isCaused: true }]
  if (later && isLastBefore(later.sides.after.from, deploy, deploys))
    subjects.push({ deploy, impact: later, isCaused: false })
  return subjects
}

/** How the routes do on what runs now. A later deploy may be the fix, or have gone back to the version before. */
function samplesNow(
  { clickhouse, project, deploys, seen }: RegressionContext,
  deploy: Deploy,
  subjects: Subject[],
  window: Window,
) {
  const running = runningVersion(seen.filter(isAt(deploy)), deploys.filter(isAt(deploy)))
  const routes = [...new Set(subjects.map(({ impact }) => impact.routeId))]
  return sampleRunning(clickhouse, project.id, deploy, running, routes, window)
}
type SamplesNow = Awaited<ReturnType<typeof samplesNow>>

/** The last time it was still worse than before. Null when never seen in the checked period. */
function lastSeenOf(
  { deploy, kind, isCaused, impact }: Omit<Regression, 'lastSeen'>,
  now: SamplesNow,
  { from }: Window,
) {
  const sample = now.get(impact.routeId)
  if (sample && STILL_WORSE[kind](impact, sample)) return sample.lastAt
  return from <= (isCaused ? deploy.ts : impact.sides.after.from) ? impact.lastAt : null
}

async function regressionsOf(
  context: RegressionContext,
  deploy: Deploy,
  window: Window,
): Promise<{ regressions: Regression[]; over: string[] }> {
  const { clickhouse, project, deploys, healthChecks, open } = context
  const impacts = await compareDeploy(clickhouse, project.id, deploy, {
    deploys,
    healthChecks,
    now: window.to,
  })
  const subjects = impacts.flatMap((impact) => subjectsOf(impact, deploy, deploys))
  const worse = subjects.filter(({ impact }) => isWorse(impact))
  const followed = KINDS.flatMap((kind) =>
    subjects.map((subject) => ({ kind, subject, fingerprint: fingerprintOf(kind, subject) })),
  ).filter(({ fingerprint }) => open.has(fingerprint))
  const watched = [...worse, ...followed.map(({ subject }) => subject)]
  if (watched.length === 0) return { regressions: [], over: [] }

  const now = await samplesNow(context, deploy, watched, window)
  const found = await Promise.all(
    worse.flatMap((subject) =>
      [
        ...(subject.impact.latency === 'slower' ? [slower(context, subject)] : []),
        ...(subject.impact.errors === 'more' ? [failing(context, subject)] : []),
      ].map(async (regression) => ({ ...(await regression), ...subject })),
    ),
  )
  return {
    regressions: found.flatMap((regression) => {
      if (!regression.isCaused && regression.isCovered) return []
      const lastSeen = lastSeenOf(regression, now, window)
      return lastSeen === null ? [] : [{ ...regression, lastSeen }]
    }),
    over: followed.flatMap(({ kind, subject: { impact }, fingerprint }) => {
      const sample = now.get(impact.routeId)
      return sample && IS_OVER[kind](impact, sample) ? [fingerprint] : []
    }),
  }
}

/** Another deploy close by explains the same issue better. What happens in one environment explains nothing in another. */
const isBlamedOn = (a: Regression, b: Regression) =>
  a.kind === b.kind &&
  a.isCaused &&
  b.isCaused &&
  a.impact.routeId === b.impact.routeId &&
  a.deploy.environment === b.deploy.environment &&
  Math.abs(a.deploy.ts - b.deploy.ts) < COMPARE_MS &&
  b.blame > a.blame

/** Routes that got slower or failed more often after a deploy, whether or not the deploy did it */
export async function detectRegressions(context: DetectContext, window: Window): Promise<Detected> {
  const { clickhouse, project } = context
  const deploys = context.deploys.filter(
    ({ id, ts }) => ts < window.to && (ts > window.to - DAY || context.regressed.has(id)),
  )
  if (deploys.length === 0) return { findings: [], over: [] }
  const [seen, healthChecks] = await Promise.all([
    seenVersions(clickhouse, project.id),
    healthCheckIdsOf(clickhouse, project, Math.min(...deploys.map(({ ts }) => ts))),
  ])
  const regressions: Regression[] = []
  const over: string[] = []
  for (const deploy of deploys) {
    const result = await regressionsOf({ ...context, seen, healthChecks }, deploy, window)
    regressions.push(...result.regressions)
    over.push(...result.over)
  }

  const findings = regressions
    .filter((regression) => !regressions.some((other) => isBlamedOn(regression, other)))
    .map((regression): Finding => {
      const { kind, title, evidence, lastSeen, deploy, impact, isCaused } = regression
      return {
        kind,
        fingerprint: fingerprintOf(kind, regression),
        title,
        service: deploy.service,
        environment: deploy.environment,
        routeId: impact.routeId,
        evidence,
        suspect: isCaused ? deploy : null,
        firstSeen: impact.firstAt,
        lastSeen,
      }
    })
  return { findings, over }
}
