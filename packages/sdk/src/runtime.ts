import type { IncomingMessage } from 'node:http'
import type { Logger, Meter, Tracer } from '@opentelemetry/api'
import type { Layer } from '@vittas/semantics'

/** Layers of functions that run before the handler */
export type RequestLayer = Extract<Layer, 'middleware' | 'guard' | 'pipe'>

/** What the data of the SDK says about who made it */
export const SCOPE = '@vittas/sdk'

/** What a framework knows that Node.js cannot tell */
export type FrameworkRules = {
  /** Requests that say nothing about the app, such as for the files that its build made, are left out */
  isMeasured?(request: IncomingMessage): boolean
  /**
   * Others answer on the same server, such as Vite and Nitro with the files of the app.
   * Only what reaches the adapter, or has a step in it, is a request of the app, and that is known when it is over.
   */
  isShared?: boolean
  /** Asked when the request is over, for a framework that does not say it with `setRoute` */
  routeOf?(request: IncomingMessage): string | undefined
  /** Where the framework has built the app, inside the folder of the app. Nothing when it runs without a build. */
  buildFolder?(): string | undefined
  /** Gives a line of a stack a path in `node_modules` when the framework has put a library somewhere else */
  markLibrary?(frame: string): string
  /** Runs work of the SDK where the framework does not take it for work of the app */
  aside?<T>(work: () => T): T
}

export type Runtime = {
  tracer: Tracer
  meter: Meter
  /** Missing when the app does not send its logs */
  loggerOf?: (name: string) => Logger
  framework: string
  layers: Record<string, RequestLayer>
  rules?: FrameworkRules
  /** Libraries that use OpenTelemetry send through the SDK from now on, unless the app has set it up for them */
  offer(): void
  flush(): Promise<void>
}

/** An app may load the SDK as both ESM and CommonJS. The two copies have to share the same state. */
const KEY = Symbol.for('vittas.runtime')
const WAITING = Symbol.for('vittas.waiting')
const shared = globalThis as { [KEY]?: Runtime; [WAITING]?: (() => void)[] }

/** An app that never starts the SDK can go on making metrics for as long as it runs */
const MAX_WAITING = 1_000

/** Every call of the app asks for it, and reading a global takes longer than reading a variable */
let known: Runtime | undefined

export const getRuntime = () => (known ??= shared[KEY])

export const setRuntime = (runtime: Runtime | undefined) => {
  known = shared[KEY] = runtime
  if (runtime) for (const work of shared[WAITING]?.splice(0) ?? []) work()
}

/**
 * For what reads the clock or makes an ID. Next.js stops making a page in advance when something in it does that,
 * because the page would then be another one each time, and the app would answer 500 only because it is measured.
 */
export function aside<T>(work: () => T): T {
  const rules = getRuntime()?.rules
  return rules?.aside ? rules.aside(work) : work()
}

/** Runs once the SDK has started. Without an API key that never happens. */
export function whenStarted(work: () => void) {
  if (getRuntime()) return work()
  const waiting = (shared[WAITING] ??= [])
  if (waiting.length < MAX_WAITING) waiting.push(work)
}
