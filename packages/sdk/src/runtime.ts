import type { Logger, Meter, Tracer } from '@opentelemetry/api'
import type { Layer } from '@vittas/semantics'

/** Layers of functions that run before the handler */
export type RequestLayer = Extract<Layer, 'middleware' | 'guard' | 'pipe'>

/** What the data of the SDK says about who made it */
export const SCOPE = '@vittas/sdk'

export type Runtime = {
  tracer: Tracer
  meter: Meter
  /** Missing when the app does not send its logs */
  loggerOf?: (name: string) => Logger
  framework: string
  layers: Record<string, RequestLayer>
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

/** Runs once the SDK has started. Without an API key that never happens. */
export function whenStarted(work: () => void) {
  if (getRuntime()) return work()
  const waiting = (shared[WAITING] ??= [])
  if (waiting.length < MAX_WAITING) waiting.push(work)
}
