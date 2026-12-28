import { AsyncLocalStorage } from 'node:async_hooks'
import http, { type Agent, type IncomingMessage } from 'node:http'
import https from 'node:https'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { context, ROOT_CONTEXT } from '@opentelemetry/api'
import { suppressTracing } from '@opentelemetry/core'
import { convertLegacyHttpOptions } from '@opentelemetry/otlp-exporter-base/node-http'
import { API_KEY_HEADER, SDK_VERSION } from '@vittas/semantics'
import type { Connection, SignalName } from './connection'
import { reportMistake, safely } from './safely'
import type { Delivery } from './send-now'

/** Vittas that says nothing for this long, also while connecting, does not answer */
const SILENCE_MS = 5_000
/** Most restarts of Vittas take a moment. Later tries come less often, but an app still notices soon that it is back. */
const FIRST_REST_MS = 1_000
const LONGEST_REST_MS = 5_000
/** A proxy that limits requests can ask for a longer rest, but not for one without end */
const LONGEST_ASKED_REST_MS = 60_000
/** Enough for about 200,000 steps, because they are compressed. Dropping new data is better than using memory without end. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024

const compress = promisify(gzip)

/** Uses the certificates, the proxy and the further headers that the variables of OpenTelemetry name */
function createTransport(signal: SignalName, url: string) {
  const { agentFactory, headers } = convertLegacyHttpOptions(
    { url },
    signal.toUpperCase(),
    `v1/${signal}`,
    {},
  )
  const { protocol } = new URL(url)
  let agent: Agent | Promise<Agent> | undefined
  return async (batch: Delivery) => {
    agent ??= agentFactory(protocol)
    const options = {
      method: 'POST',
      headers: { ...(await headers()), ...batch.headers },
      agent: await agent,
      timeout: SILENCE_MS,
    }
    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>()
    const request = (protocol === 'https:' ? https : http).request(url, options, resolve)
    request
      .on('error', reject)
      .on('timeout', () => request.destroy())
      // The app decides when it is done. Only `flush` makes it wait, and not for long.
      .on('socket', (socket) => socket.unref())
      .end(batch.body)
    const answer = await promise
    // The status says everything. The rest has to be read before the connection can be used again.
    answer.on('error', () => {}).resume()
    return answer
  }
}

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
  readonly #url: string
  readonly #apiKey: string
  readonly #connection: Connection
  readonly #send: ReturnType<typeof createTransport>
  readonly #waiting = new Set<Delivery>()
  /** A batch can wait for long, and must not keep the request alive that happens to be running when it is posted */
  readonly #outside = AsyncLocalStorage.snapshot()
  #lastDelivery = Promise.resolve()

  constructor(signal: SignalName, url: string, apiKey: string, connection: Connection) {
    this.#signal = signal
    this.#url = url
    this.#apiKey = apiKey
    this.#connection = connection
    this.#send = createTransport(signal, url)
  }

  get isEmpty() {
    return this.#waiting.size === 0
  }

  get isFailing() {
    return this.#connection.isFailing(this.#signal)
  }

  /** Everything that Vittas has not confirmed, also what is on its way right now */
  get waiting(): Delivery[] {
    return [...this.#waiting]
  }

  post(serialize: () => Uint8Array | undefined) {
    const waitingBytes = this.waiting.reduce((sum, { body }) => sum + body.length, 0)
    if (waitingBytes >= MAX_WAITING_BYTES) return this.#connection.dropped()
    const body = safely(serialize)
    if (!body) return
    const batch = this.deliveryOf(body)
    this.#waiting.add(batch)
    this.#lastDelivery = this.#outside(() => this.#deliver(batch, this.#lastDelivery))
  }

  deliveryOf(body: Uint8Array): Delivery {
    const headers = {
      [API_KEY_HEADER]: this.#apiKey,
      'content-type': 'application/json',
      'user-agent': `vittas-sdk/${SDK_VERSION}`,
    }
    return { url: this.#url, headers, body }
  }

  /** Waits for everything that is on its way */
  async flush() {
    await this.#lastDelivery
  }

  async #deliver(batch: Delivery, before: Promise<void>) {
    try {
      batch.body = await compress(batch.body)
      batch.headers['content-encoding'] = 'gzip'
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

  /** Undefined when Vittas could not be reached */
  #attempt(batch: Delivery) {
    return context.with(suppressTracing(ROOT_CONTEXT), () => this.#send(batch)).catch(() => undefined)
  }
}
