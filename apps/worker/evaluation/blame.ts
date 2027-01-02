/**
 * Measures how often an error that has nothing to do with a deploy gets one as its likely cause, and how many errors
 * that a deploy did bring are found. Prints Markdown tables. Needs no database, because only the decision is measured:
 * `suspects.integration.test.ts` proves that the requests are counted right.
 *
 *   bun run eval:blame
 */
import type { Deploy, StackFrame } from '@vittas/contracts'
import { isLikelyCause, percent } from '@vittas/core'
import { candidateOf } from '../src/suspect-deploy'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** The first ones only give the rules something to compare with */
const WARM_UP = 35
const DAYS = 105
const ERRORS = 20_000

/** The hours of the day at which a team deploys, by the day of the week from Monday on */
const RHYTHMS: Record<string, (weekday: number) => number[]> = {
  'Once a week': (day) => (day === 1 ? [14] : []),
  'Three times a week': (day) => ([0, 2, 4].includes(day) ? [14] : []),
  'Every weekday': (day) => (day < 5 ? [14] : []),
  'Three times every weekday': (day) => (day < 5 ? [10, 14, 17] : []),
}
/** How many files an app has, and how many of them a deploy changes */
const FILES = 60
const CHANGED = 5
/** How often the route of an error is called */
const REQUESTS_A_DAY = 2_000
/** One in so many requests gets to the code that a deploy broke */
const RARITIES = [1, 20, 200]

let seed = 7
const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647

/** At night an app gets a tenth of the requests that it gets at noon. How many had come in until a moment. */
function requestsUntil(ts: number) {
  const turns = (ts / DAY) * 2 * Math.PI
  return (REQUESTS_A_DAY / DAY) * (ts - ((0.82 * DAY) / (2 * Math.PI)) * Math.sin(turns))
}

function momentOf(request: number) {
  let [from, to] = [0, 2 * DAYS * DAY]
  while (to - from > 1) {
    const middle = (from + to) / 2
    if (requestsUntil(middle) < request) from = middle
    else to = middle
  }
  return to
}

/** Some files are changed all the time, and those are also in the stack of most errors */
const anyFile = () => `src/file-${Math.floor(FILES * random() ** 2)}.ts`
const filesOf = (count: number) => [...new Set(Array.from({ length: count }, anyFile))]
const stackOf = (files: string[]): StackFrame[] =>
  files.map((file) => ({ fn: 'run', file, line: 1, inApp: true }))

function deploysOf(hoursOn: (weekday: number) => number[], saysFiles: boolean): Deploy[] {
  const moments = Array.from({ length: DAYS }, (_, day) =>
    hoursOn(day % 7).map((hour) => day * DAY + hour * HOUR),
  )
  return moments
    .flat()
    .map((ts, i) => ({
      id: String(i),
      service: 'shop',
      environment: 'production',
      version: String(i),
      previousVersion: null,
      ts,
      source: 'reported' as const,
      commit: null,
      message: null,
      author: null,
      filesChanged: saysFiles ? filesOf(CHANGED) : [],
    }))
    .toReversed()
}

type FirstSeen = { at: number; stack: StackFrame[] }
type Rule = (error: FirstSeen, deploys: Deploy[]) => Deploy | null

const runningAt = (deploys: Deploy[], at: number) => deploys.find(({ ts }) => ts <= at)!

const vittas: Rule = ({ at, stack }, deploys) => {
  const { version } = runningAt(deploys, at)
  const candidate = candidateOf({ at, version, absentSince: 0 }, deploys)
  if (!candidate) return null
  const { deploy, quietSince } = candidate
  const until = requestsUntil(deploy.ts)
  const quiet = {
    before: Math.round(until - requestsUntil(quietSince)),
    after: Math.ceil(requestsUntil(at) - until),
  }
  const earlier = deploys.filter(({ ts }) => ts < deploy.ts)
  return isLikelyCause(deploy, { quiet, stack, earlier }) ? deploy : null
}

const within =
  (time: number): Rule =>
  ({ at }, deploys) => {
    const deploy = runningAt(deploys, at)
    return at - deploy.ts <= time ? deploy : null
  }

/** Of errors that start with any request, the share for which a rule names a deploy */
function wronglyBlamed(rule: Rule, deploys: Deploy[]) {
  const [from, to] = [requestsUntil(WARM_UP * DAY), requestsUntil(DAYS * DAY)]
  let blamed = 0
  for (let i = 0; i < ERRORS; i++) {
    // Spread evenly, so the result doesn't depend on luck
    const at = momentOf(from + ((i + random()) / ERRORS) * (to - from))
    if (rule({ at, stack: stackOf(filesOf(3)) }, deploys)) blamed++
  }
  return blamed / ERRORS
}

/** Of errors that a deploy brought, the share for which a rule names that deploy */
function found(rule: Rule, deploys: Deploy[], rarity: number) {
  const causes = deploys.filter(({ ts }) => ts > WARM_UP * DAY && ts < (DAYS - 7) * DAY)
  let right = 0
  for (let i = 0; i < ERRORS; i++) {
    const cause = causes[Math.floor(random() * causes.length)]!
    const requests = rarity === 1 ? 1 : Math.ceil(Math.log(1 - random()) / Math.log(1 - 1 / rarity))
    const at = momentOf(requestsUntil(cause.ts) + requests)
    const stack = stackOf([...cause.filesChanged.slice(0, 1), ...filesOf(2)])
    if (rule({ at, stack }, deploys)?.id === cause.id) right++
  }
  return right / ERRORS
}

const RULES: [name: string, rule: Rule, saysFiles: boolean][] = [
  ['Within a day', within(DAY), false],
  ['Within an hour', within(HOUR), false],
  ['**Vittas**', vittas, false],
  ['**Vittas**, when CI says which files changed', vittas, true],
]

const headingOf = (rarity: number) =>
  rarity === 1 ? 'Found, every request fails' : `Found, 1 in ${rarity} fails`

const line = (cells: string[]) => console.log(`| ${cells.join(' | ')} |`)

for (const [rhythm, hoursOn] of Object.entries(RHYTHMS)) {
  console.log(`\n${rhythm}\n`)
  line(['Rule', 'Blamed without a reason', ...RARITIES.map(headingOf)])
  line(['---', '---', ...RARITIES.map(() => '---')])
  for (const [name, rule, saysFiles] of RULES) {
    const deploys = deploysOf(hoursOn, saysFiles)
    line([
      name,
      percent(wronglyBlamed(rule, deploys)),
      ...RARITIES.map((rarity) => percent(found(rule, deploys, rarity))),
    ])
  }
}
