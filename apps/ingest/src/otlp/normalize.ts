import type { Process } from '@vitthas/contracts'
import type { Source } from '@vitthas/core'
import { UNNAMED_ENVIRONMENT } from '@vitthas/semantics'
import type { Attributes } from './attributes'
import type { FromResource } from './decode'
import { stableName } from './semconv'

/** Longer values are usually payloads that were attached by accident */
export const MAX_VALUE = 8_192
export const MAX_STACK = 32_768
const MAX_ATTRIBUTES = 128

const HOUR = 3_600_000
/** Accepted time range. A clock that is far off would create new ClickHouse partitions forever. */
const MAX_AGE = 7 * 24 * HOUR
const MAX_AHEAD = HOUR

export const TRACE_ID = /^(?!0{32})[0-9a-f]{32}$/
export const SPAN_ID = /^(?!0{16})[0-9a-f]{16}$/

/** epoch ms with decimals down to microseconds */
export const nanoToMs = (nano: bigint) => Number(nano / 1000n) / 1000

export const isAcceptedTime = (ms: number, now: number) => ms > now - MAX_AGE && ms < now + MAX_AHEAD

export const cleanAttributes = (attributes: Attributes): Attributes =>
  Object.fromEntries(
    Object.entries(attributes)
      .slice(0, MAX_ATTRIBUTES)
      .map(([key, value]) => [stableName(key), value.slice(0, MAX_VALUE)]),
  )

export const sourceOf = (resource: Attributes): Source => ({
  service: resource['service.name'] || 'unknown_service',
  serviceVersion: resource['service.version'] ?? '',
  environment:
    resource['deployment.environment.name'] || resource['deployment.environment'] || UNNAMED_ENVIRONMENT,
})

/** Tells the processes of one service apart, by the first name that is known. Traces and metrics have to agree on it. */
export const instanceOf = (resource: Attributes) =>
  resource['service.instance.id'] ||
  resource['k8s.pod.name'] ||
  resource['container.id'] ||
  [resource['host.name'], resource['process.pid']].filter(Boolean).join(':')

/** The process that sent this, as it was at a moment */
export function processOf(resource: Attributes, atMs: number): Process {
  const { 'process.runtime.name': name = '', 'process.runtime.version': version = '' } = resource
  const startedAt = Date.parse(resource['process.creation.time'] ?? '')
  return {
    host: resource['host.name'] ?? '',
    // OpenTelemetry says `nodejs` and `cpython`, and everyone else says `node` and `python`
    runtime: `${name.replace(/^nodejs$/, 'node').replace(/^cpython$/, 'python')} ${version}`.trim(),
    uptimeMs: startedAt < atMs ? atMs - startedAt : 0,
  }
}

export type Normalized<Item> = { items: Item[]; rejected: number }

/** Converts what was sent to the system's own type. What is invalid is skipped and counted for the sender instead of dropping the batch. */
export const normalizer =
  <Raw, Item>(normalize: (resource: Attributes, raw: Raw, now: number) => Item | null) =>
  (sent: FromResource<Raw>[], now = Date.now()): Normalized<Item> => {
    const items: Item[] = []
    let rejected = 0
    for (const { resource, items: received } of sent) {
      for (const raw of received) {
        const item = normalize(resource, raw, now)
        if (item) items.push(item)
        else rejected++
      }
    }
    return { items, rejected }
  }
