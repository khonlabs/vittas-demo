import { cleanText, type Process } from '@vittas/contracts'
import type { Source } from '@vittas/core'
import { FW, UNNAMED_ENVIRONMENT } from '@vittas/semantics'
import type { Attributes } from './attributes'
import type { FromResource } from './decode'
import { knownMethod, METHOD } from './http-method'
import { stableName } from './semconv'

/** Longer values are usually payloads that were attached by accident */
const MAX_VALUE = 8_192
export const MAX_STACK = 32_768
/** What says who sent it, and other names that many rows repeat. The name of a host has at most 253 characters. */
export const MAX_NAME = 256

const HOUR = 3_600_000
/** Accepted time range. A clock that is far off would create new ClickHouse partitions forever. */
const MAX_AGE = 7 * 24 * HOUR
const MAX_AHEAD = HOUR

export const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/
export const SPAN_ID = /^(?!0{16})[0-9a-f]{16}$/

/** epoch ms with decimals down to microseconds */
export const nanoToMs = (nano: bigint) => Number(nano / 1000n) / 1000

export const isAcceptedTime = (ms: number, now: number) => ms > now - MAX_AGE && ms < now + MAX_AHEAD

/** A slice would keep all of the text in memory, so what is left of a longer one is copied. That also mends an emoji cut in half. */
const cut = (text: string, max: number) =>
  text.length > max ? Buffer.from(text.slice(0, max)).toString() : text

/** Every text that is stored goes through here */
export const clean = (text: string, max = MAX_VALUE) => cleanText(cut(text, max))

/** What the caller of an app wrote, in the words of the caller */
const HIDDEN = 'http.request.method_original'

export function cleanAttributes(attributes: Attributes): Attributes {
  const entries = Object.entries(attributes)
    .filter(([key]) => key !== HIDDEN)
    .map(([key, value]) => [clean(stableName(key), MAX_NAME), clean(value)])
  const cleaned = Object.fromEntries(entries) as Attributes
  if (cleaned[METHOD]) cleaned[METHOD] = knownMethod(cleaned[METHOD])
  return cleaned
}

/** Who sent the data, read once for everything in it */
export type Sender = {
  source: Source
  /** Tells the processes of one service apart. A request and a metric of the same process have the same one. */
  instance: string
  framework: string
  /** The process, as it was at a moment */
  processAt: (atMs: number) => Process
}

function senderOf(resource: Attributes): Sender {
  const read = (name: string) => clean(resource[name] ?? '', MAX_NAME)
  const host = read('host.name')
  // OpenTelemetry says `nodejs` and `cpython`, and everyone else says `node` and `python`
  const runtimeName = read('process.runtime.name')
    .replace(/^nodejs$/, 'node')
    .replace(/^cpython$/, 'python')
  const runtime = `${runtimeName} ${read('process.runtime.version')}`.trim()
  const startedAt = Date.parse(read('process.creation.time'))
  return {
    source: {
      service: read('service.name') || 'unknown_service',
      serviceVersion: read('service.version'),
      environment:
        read('deployment.environment.name') || read('deployment.environment') || UNNAMED_ENVIRONMENT,
    },
    instance:
      read('service.instance.id') ||
      read('k8s.pod.name') ||
      read('container.id') ||
      [host, read('process.pid')].filter(Boolean).join(':'),
    framework: read(FW.name),
    processAt: (atMs) => ({ host, runtime, uptimeMs: startedAt < atMs ? atMs - startedAt : 0 }),
  }
}

export type Normalized<Item> = { items: Item[]; rejected: number }

/** Converts what was sent to the system's own type. What is invalid is skipped and counted for the sender instead of dropping the batch. */
export const normalizer =
  <Raw, Item>(normalize: (sender: Sender, raw: Raw, now: number) => Item | null) =>
  (sent: FromResource<Raw>[], now = Date.now()): Normalized<Item> => {
    const items: Item[] = []
    let rejected = 0
    for (const { resource, items: received } of sent) {
      if (received.length === 0) continue
      const sender = senderOf(resource)
      for (const raw of received) {
        const item = normalize(sender, raw, now)
        if (item) items.push(item)
        else rejected++
      }
    }
    return { items, rejected }
  }
