import type { Layer } from '@vittas/semantics'

/** Layers of functions that run before the handler */
export type RequestLayer = Extract<Layer, 'middleware' | 'guard' | 'pipe'>

export type Runtime = {
  framework: string
  /** False when the app has already set up OpenTelemetry, so the SDK controls only the spans it creates */
  ownsProvider: boolean
  /** Whether loggers that the SDK does not know by itself should hand over their lines */
  sendsLogs: boolean
  layers: Record<string, RequestLayer>
  /** Whether everything arrived in time */
  flush(): Promise<boolean>
}

/** An app may load the SDK as both ESM and CommonJS. The two copies have to share the same state. */
const KEY = Symbol.for('vittas.runtime')
const WAITING = Symbol.for('vittas.waiting')
const shared = globalThis as { [KEY]?: Runtime; [WAITING]?: (() => void)[] }

export const getRuntime = () => shared[KEY]

export const setRuntime = (runtime: Runtime | undefined) => {
  shared[KEY] = runtime
  if (runtime) for (const work of shared[WAITING]?.splice(0) ?? []) work()
}

/** Runs once the SDK has started. Without an API key that never happens. */
export function whenStarted(work: () => void) {
  if (getRuntime()) return work()
  shared[WAITING] ??= []
  shared[WAITING].push(work)
}
