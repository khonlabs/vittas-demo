/**
 * Compares our way of finding routes that got worse after a deploy with common approaches. Prints a Markdown table.
 * Simulates several new days that were never used to tune the limits, and sends them through the real receiver into real databases.
 * The worker looks every minute, and anything it says once has been said. So every method looks again and again through the day.
 *
 *   bun run eval:regressions
 */
import {
  compareDeploy,
  type CountedProject,
  healthCheckIdsOf,
  sampleRoutes,
  sidesOf,
} from '@vittas/clickhouse'
import type { Deploy } from '@vittas/contracts'
import { batchesOf, COMPARE_MS, type CompareWindow, routeLabel, type Sample } from '@vittas/core'
import { listDeployments } from '@vittas/postgres'
import { type Scenario, SCENARIOS, simulate } from '@vittas/simulator'
import { createTestDatabases, createTestProject, startIngest } from '@vittas/testing'
import { findIssues } from '../src/jobs/detect-issues'

const DAYS = 10
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Math.floor(Date.now() / HOUR) * HOUR - HOUR / 2
/** Often after a deploy, when there are few requests and much can still change, and then less often */
const LOOKS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360].map((minutes) => minutes * MINUTE)
/** More at a time only wait for the same databases */
const AT_ONCE = 4

type Kind = 'latency_regression' | 'error_rate_regression'
type Claim = { kind: Kind; service: string; version: string; route: string }
type Run = { scenario: Scenario; project: CountedProject }

const REGRESSIONS: readonly string[] = ['latency_regression', 'error_rate_regression'] satisfies Kind[]

const db = await createTestDatabases()

async function simulateDays() {
  const { endpoint, stop } = await startIngest(db.env)
  const runs: Run[] = []
  for (let day = 1; day <= DAYS; day++)
    await Promise.all(
      SCENARIOS.map(async (scenario) => {
        const { project, apiKey } = await createTestProject(db.postgres, `${scenario.name} ${day}`)
        const seed = scenario.seed + day
        await simulate({ scenario, endpoint, apiKey: apiKey.secret, seed, now: NOW })
        runs.push({ scenario, project })
      }),
    )
  await stop()
  return runs
}

type Rule = {
  minimum: number
  /** Picks traces by the version that really ran, or only by whether they came before or after the deploy */
  byVersion: boolean
}

const failureRate = ({ count, failures }: Sample) => failures / count

const worseKinds = (before: Sample, after: Sample): Kind[] => [
  ...(after.p95 > before.p95 * 1.2 && after.p95 - before.p95 >= 10 ? ['latency_regression' as const] : []),
  ...(failureRate(after) > failureRate(before) + 0.01 ? ['error_rate_regression' as const] : []),
]

/** Compares the two hours before and after directly and reports anything over the limit, like a plain alert rule */
async function thresholdClaims(
  project: CountedProject,
  deploy: Deploy,
  now: number,
  { minimum, byVersion }: Rule,
) {
  const { clickhouse } = db
  const healthChecks = await healthCheckIdsOf(clickhouse, project, deploy.ts)
  const routes = await compareDeploy(clickhouse, project.id, deploy, { deploys: [], healthChecks, now })
  const window: CompareWindow = {
    from: deploy.ts - COMPARE_MS,
    deployedAt: deploy.ts,
    start: deploy.ts,
    to: Math.min(deploy.ts + COMPARE_MS, now),
  }
  const sides = byVersion
    ? sidesOf(deploy, window)
    : { before: { from: window.from, to: deploy.ts }, after: { from: deploy.ts, to: window.to } }
  const [before, after] = await Promise.all(
    [sides.before, sides.after].map((side) =>
      sampleRoutes(
        clickhouse,
        project.id,
        deploy,
        routes.map(({ routeId }) => routeId),
        side,
      ),
    ),
  )
  return routes.flatMap((route): Claim[] => {
    const [earlier, later] = [before!.get(route.routeId), after!.get(route.routeId)]
    if (!earlier || !later || Math.min(earlier.count, later.count) < minimum) return []
    const { service, version } = deploy
    return worseKinds(earlier, later).map((kind) => ({ kind, service, version, route: routeLabel(route) }))
  })
}

type Method = (project: CountedProject, now: number) => Promise<Claim[]>

const threshold =
  (rule: Rule): Method =>
  async (project, now) => {
    const deploys = await listDeployments(db.postgres, project.id, { from: now - 24 * HOUR, to: now })
    return (await Promise.all(deploys.map((deploy) => thresholdClaims(project, deploy, now, rule)))).flat()
  }

const vittas: Method = async (project, now) => {
  const { findings } = await findIssues(db, project, now)
  return findings.flatMap(({ kind, suspect, evidence }): Claim[] => {
    const metric = evidence.find((item) => item.type === 'metric')
    if (!REGRESSIONS.includes(kind) || !suspect || !metric) return []
    const { service, version } = suspect
    return [{ kind: kind as Kind, service, version, route: metric.label }]
  })
}

const METHODS: Record<string, Method> = {
  'Limit, by time only': threshold({ minimum: 1, byVersion: false }),
  'Limit, by time only, at least 20 requests': threshold({ minimum: 20, byVersion: false }),
  'Limit, by the version that ran, at least 20 requests': threshold({ minimum: 20, byVersion: true }),
  '**Vittas**': vittas,
}

const keyOf = ({ kind, service, version, route }: Claim) => [kind, service, version, route].join(' ')

/** Everything that a method says at any time of the day */
async function claimsDuringTheDay({ project }: Run, claimsOf: Method) {
  const deploys = await listDeployments(db.postgres, project.id, { from: NOW - 24 * HOUR, to: NOW })
  const times = deploys.flatMap(({ ts }) => LOOKS.map((after) => ts + after)).filter((time) => time < NOW)
  const claimed = new Set<string>()
  for (const now of [...times, NOW])
    for (const claim of await claimsOf(project, now)) claimed.add(keyOf(claim))
  return claimed
}

async function score(runs: Run[], claimsOf: Method) {
  const claims: Set<string>[] = []
  for (const batch of batchesOf(runs, AT_ONCE))
    claims.push(...(await Promise.all(batch.map((run) => claimsDuringTheDay(run, claimsOf)))))
  let [injected, found, right, wrong] = [0, 0, 0, 0]
  for (const [index, { scenario }] of runs.entries()) {
    const problems = scenario.problems.filter(({ kind }) => REGRESSIONS.includes(kind))
    const answers = new Set(problems.map((problem) => keyOf(problem as Claim)))
    // Very mild planted issues may or may not be found, so they do not count as required
    const expected = problems.filter(({ faint }) => !faint).map((problem) => keyOf(problem as Claim))
    const claimed = claims[index]!
    const correct = [...claimed].filter((key) => answers.has(key)).length
    injected += expected.length
    found += expected.filter((key) => claimed.has(key)).length
    right += correct
    wrong += claimed.size - correct
  }
  return { injected, found, wrong, precision: right / (right + wrong), perDay: wrong / runs.length }
}

const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`

try {
  const runs = await simulateDays()
  console.log(`${runs.length} days of ${SCENARIOS.length} simulated systems\n`)
  console.log(
    '| Method | Planted issues found | False alarms | False alarms per system per day | Precision |',
  )
  console.log('| --- | --- | --- | --- | --- |')
  for (const [name, claimsOf] of Object.entries(METHODS)) {
    const { injected, found, wrong, precision, perDay } = await score(runs, claimsOf)
    console.log(
      `| ${name} | ${found}/${injected} | ${wrong} | ${perDay.toFixed(1)} | ${percent(precision)} |`,
    )
  }
} finally {
  await db.drop()
}
