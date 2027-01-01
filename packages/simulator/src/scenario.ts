import type { IssueKind } from '@vittas/contracts'
import type { KnownFramework, Layer, LogLevel } from '@vittas/semantics'
import type { Rng } from './random'

export type Frame = { fn: string; file: string; line: number }
export type Failure = { type: string; message: string; stack: Frame[] }
export type ErrorDef = { type: string; message: (r: Rng) => string; stack: Frame[] }

/** A tree of steps before it becomes spans. Start times come from the order of the children. */
export type Node = {
  service: string
  framework: KnownFramework
  name: string
  layer: Layer
  native: string
  self: number
  children: Node[]
  error?: Failure
  attributes?: Record<string, string | number>
}

export type BuildContext = {
  /** Name of the first span of this route */
  label: string
  r: Rng
  ts: number
  /** Whether it happens after this deploy */
  after: (deployId: string) => boolean
}

export type RouteDef = {
  id: string
  method: string
  path: string
  service: string
  /** Every service the request passes through */
  via: string[]
  weight: number
  build: (ctx: BuildContext) => { root: Node; status: number }
}

export type DeployDef = {
  id: string
  service: string
  version: string
  previousVersion: string
  ts: number
  commit: string
  message: string
  author: string
  filesChanged: string[]
}

/** Code that runs in a step. It goes by the name of the step, so the routes don't have to repeat it. */
type InStep = { service: string; step: string }

/** A line that the code writes to its log */
export type LogDef = InStep & {
  /** Written when the step fails. The other lines are only written when it works. */
  failed?: true
  level: LogLevel
  logger: string
  line: (r: Rng) => { message: string; attributes?: Record<string, string | number> }
}

/** Something that the code counts each time the step works */
export type CounterDef = InStep & {
  name: string
  unit: string
  description: string
  /** Counted apart for each of these. Earlier values are more common. */
  by: { attribute: string; values: string[] }
}

/** Something that the code times whenever the step runs, also when it fails */
export type TimerDef = InStep & { name: string; description: string }

/** One hidden issue. For each kind of error, see `ErrorDef`. */
export type Problem = {
  kind: Exclude<IssueKind, 'error'>
  /** The service that causes it */
  service: string
  /** The route name as shown in the UI */
  route: string
  /** The version that causes it. Leave out when it existed before or comes from another system. */
  version?: string
  /** Visible in only a few requests, so some data sets are not enough to conclude */
  faint?: true
}

/** One simulated system with hidden issues to find */
export type Scenario = {
  id: string
  name: string
  description: string
  seed: number
  /** Requests in 24 hours */
  requests: number
  services: Record<string, { framework: KnownFramework; version: string; kind: 'http' | 'worker' }>
  deploys: DeployDef[]
  routes: RouteDef[]
  logs: LogDef[]
  counters: CounterDef[]
  timers: TimerDef[]
  /** The answers. Detectors must find all of them and nothing else. */
  problems: Problem[]
}

/** App frames and library frames are told apart by the path in the stack trace */
export const app = (fn: string, file: string, line: number): Frame => ({ fn, file, line })
export const lib = app

export const HOUR = 3_600_000
/** Events in a scenario are written relative to this time, then moved to real time when sent */
export const SCENARIO_NOW = Date.parse('2026-12-24T10:30:00+07:00')
/** A scenario is one day of a system */
export const SCENARIO_START = SCENARIO_NOW - 24 * HOUR
export const at = (iso: string) => Date.parse(`${iso}+07:00`)

/** The version of a service that runs at this time. A deploy starts a new process. */
export function processAt(scenario: Scenario, service: string, ts: number) {
  const deploy = scenario.deploys.findLast((d) => d.service === service && d.ts <= ts)
  return {
    version: deploy?.version ?? scenario.services[service]?.version ?? '',
    startedAt: deploy?.ts ?? SCENARIO_START,
  }
}
