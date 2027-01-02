import { AsyncLocalStorage } from 'node:async_hooks'
import type { IncomingMessage } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { context, ROOT_CONTEXT } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'
import type { Connection, SignalName } from './connection'
import { reportMistake, safely } from './safely'
import { createTransport, type Delivery, type Target } from './transport'

/** Most restarts of Vittas take a moment. Later tries come less often, but an app still notices soon that it is back. */
const FIRST_REST_MS = 1_000
const LONGEST_REST_MS = 5_000
/** A proxy that limits requests can ask for a longer rest, but not for one without end */
const LONGEST_ASKED_REST_MS = 60_000
/** Enough for about 200,000 steps, because they are compressed. Dropping new data is better than using memory without end. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024

const compress = promisify(gzip)

function restAfter(tries: number, answer: IncomingMessage | undefined) {
  const rest = Math.min(FIRST_REST_MS * 2 ** tries, LONGEST_REST_MS)
  const askedSeconds = Number(answer?.headers['retry-after']) || 0
  return Math.max(rest, Math.min(askedSeconds * 1_000, LONGEST_ASKED_REST_MS))
}

/**
 * Batches of one kind of data on their way to Vittas, one after the other. A batch waits here until Vittas has it,
 * so a restart of Vittas loses nothing. Sending a batch twice is safe, because Vittas knows the bytes it already has.
 */
export class Outbox {
  readonly #signal: SignalName
  readonly #target: Target
  readonly #connection: Connection
  readonly #send: ReturnType<typeof createTransport>
  readonly #waiting = new Set<Delivery>()
  /** A batch can wait for long, and must not keep the request alive that happens to be running when it is posted */
  readonly #outside = AsyncLocalStorage.snapshot()
  #lastDelivery = Promise.resolve()

  constructor(signal: SignalName, target: Target, connection: Connection) {
    this.#signal = signal
    this.#target = target
    this.#connection = connection
    this.#send = createTransport(target)
  }

  get isEmpty() {
    return this.#waiting.size === 0
  }

  /** Whether there is no point in waiting for what is on its way */
  get isAway() {
    return this.#connection.isAway(this.#signal)
  }

  /** Everything that Vittas has not confirmed, also what is on its way right now */
  get waiting(): Delivery[] {
    return [...this.#waiting]
  }

  /** `count` is how many items the batch has */
  post(count: number, serialize: () => Uint8Array | undefined) {
    const waitingBytes = this.waiting.reduce((sum, { body }) => sum + body.length, 0)
    if (waitingBytes >= MAX_WAITING_BYTES) return this.#connection.dropped(count)
    const body = safely(serialize)
    if (!body) return
    const batch = this.deliveryOf(body)
    this.#waiting.add(batch)
    this.#lastDelivery = this.#outside(() => this.#deliver(batch, this.#lastDelivery))
  }

  deliveryOf(body: Uint8Array): Delivery {
    return { ...this.#target, body }
  }

  /** Waits for everything that is on its way */
  async flush() {
    await this.#lastDelivery
  }

  async #deliver(batch: Delivery, before: Promise<void>) {
    try {
      batch.body = await compress(batch.body)
      batch.headers = { ...batch.headers, 'content-encoding': 'gzip' }
      await before
      for (let tries = 0; ; tries++) {
        await this.#connection.turnOf(this.#signal)
        const answer = await this.#attempt(batch)
        if (!this.#connection.answered(this.#signal, answer?.statusCode)) return
        await pause(restAfter(tries, answer), undefined, { ref: false })
      }
    } catch (error) {
      reportMistake(error)
    } finally {
      this.#waiting.delete(batch)
    }
  }

  /** Undefined when Vittas could not be reached. An app that measures its requests with OpenTelemetry should not see these. */
  #attempt(batch: Delivery) {
    return context.with(suppressTracing(ROOT_CONTEXT), () => this.#send(batch)).catch(() => undefined)
  }
}
