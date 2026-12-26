import { type ExportResult, ExportResultCode } from '@opentelemetry/core'
import { warn } from './warn'

/** The kinds of data that OpenTelemetry sends, each to its own path */
export type SignalName = 'traces' | 'logs' | 'metrics'

/** What the exporters of all three have in common */
type Exporter<Items> = {
  export(items: Items, done: (result: ExportResult) => void): void
  shutdown(): Promise<void>
}

/** `everything` means the other kinds of data cannot get through either, so there is no point in saying it three times */
type Problem = { message: string; everything: boolean }

const REJECTED_KEY = [401, 403]

function explain(error: Error | undefined, signal: SignalName, target: string): Problem {
  const { code } = (error ?? {}) as { code?: unknown }
  if (typeof code !== 'number') {
    return {
      everything: true,
      message: `Cannot send data to ${target}. Check that Vitthas is running and the address is right. Your app keeps working as usual.`,
    }
  }
  if (REJECTED_KEY.includes(code)) {
    return {
      everything: true,
      message: "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
    }
  }
  return {
    everything: code >= 500,
    message: `${target} answered HTTP ${code} instead of accepting ${signal}`,
  }
}

/** Sending to one receiver. Reports when it starts to fail and when it works again, not on every batch, which would bury the app's own log. */
export class Connection {
  readonly #target: string
  readonly #problems = new Map<SignalName, Problem>()
  #closing = false

  constructor(target: string) {
    this.#target = target
  }

  isFailing(signal: SignalName) {
    return this.#problems.has(signal) || [...this.#problems.values()].some(({ everything }) => everything)
  }

  /** The app is about to end. A receiver that does not answer must not keep it alive, one batch after the other. */
  close() {
    this.#closing = true
  }

  get closing() {
    return this.#closing
  }

  report(signal: SignalName, { code, error }: ExportResult) {
    if (code === ExportResultCode.FAILED) return this.#failed(signal, explain(error, signal, this.#target))
    if (!this.isFailing(signal)) return
    for (const [failing, { everything }] of this.#problems)
      if (failing === signal || everything) this.#problems.delete(failing)
    if (this.#problems.size === 0) warn('Sending data works again')
  }

  #failed(signal: SignalName, problem: Problem) {
    const known = this.isFailing(signal)
    this.#problems.set(signal, problem)
    if (!known) warn(problem.message)
  }
}

/** Sends one kind of data and tells the connection how it went */
export class ReportingExporter<Items> implements Exporter<Items> {
  readonly #signal: SignalName
  readonly #inner: Exporter<Items>
  readonly #connection: Connection
  readonly #onSend: ((items: Items) => void) | undefined
  readonly #sending = new Set<Promise<void>>()

  /** `onSend` gets every batch that is on its way */
  constructor(
    signal: SignalName,
    inner: Exporter<Items>,
    connection: Connection,
    onSend?: (items: Items) => void,
  ) {
    this.#signal = signal
    this.#inner = inner
    this.#connection = connection
    this.#onSend = onSend
  }

  get isFailing() {
    return this.#connection.isFailing(this.#signal)
  }

  export(items: Items, done: (result: ExportResult) => void) {
    if (this.#connection.closing && this.isFailing) return done({ code: ExportResultCode.FAILED })
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#sending.add(promise)
    this.#onSend?.(items)
    this.#inner.export(items, (result) => {
      this.#sending.delete(promise)
      resolve()
      this.#connection.report(this.#signal, result)
      done(result)
    })
  }

  /** Also waits for batches that were already on their way */
  async forceFlush() {
    await Promise.all(this.#sending)
  }

  shutdown() {
    return this.#inner.shutdown()
  }
}
