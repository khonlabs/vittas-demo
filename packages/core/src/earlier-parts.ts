import type { LayerTimes } from '@vittas/contracts'
import { LAYERS } from '@vittas/semantics'
import type { Span } from './span'
import { covered, type Timed } from './step-time'

/** Work that was passed on before the step around it ended. That one needs it to know where its time went. */
export type PassedStep = Timed & {
  parentSpanId: string
  /** Self time of everything in it, including downstream services */
  layers: LayerTimes
  /** Self time of what its own service did in it */
  serviceLayers: LayerTimes
}

/** What the parts of a trace that were passed on before say about one that arrives later */
export type EarlierParts = {
  /** They had the very first span. Without it, such as when a browser started the trace, more requests can come at any time. */
  startSeen: boolean
  /** They had the answer to every call and every job in a queue */
  allAnswered: boolean
  /** Hashes of the IDs of their latest spans, which take a tenth of the memory */
  spanIds: Uint32Array
  steps: PassedStep[]
}
export const NO_EARLIER_PARTS: EarlierParts = {
  startSeen: false,
  allAnswered: true,
  spanIds: new Uint32Array(),
  steps: [],
}

/** Nothing runs anymore, so a step that arrives without the one around it is only late */
export const isOver = ({ startSeen, allAnswered, steps }: EarlierParts) =>
  startSeen && allAnswered && steps.length === 0

/** A job can take a hundred thousand steps before it ends, and what it calls answers soon */
const MAX_SPAN_IDS = 1_000
const hashOf = (spanId: string) => Bun.hash.xxHash32(spanId)

export function withSpanIds(hashes: Uint32Array, spanIds: string[]) {
  const latest = spanIds.slice(-MAX_SPAN_IDS).map(hashOf)
  return new Uint32Array([...hashes, ...latest].slice(-MAX_SPAN_IDS))
}

/** One of our services called it and was passed on before, so it is a part of that and did not start anything */
export const isCalledFrom = ({ spanIds }: EarlierParts, { parentSpanId }: Span) =>
  parentSpanId !== null && spanIds.includes(hashOf(parentSpanId))

/** How many steps stay as they are. A stream begins its answer early, and then the time of each step says whether anybody waited for it. */
const MAX_STEPS = 100

const sumOf = (times: LayerTimes[]): LayerTimes => {
  const layers = LAYERS.filter((layer) => times.some((one) => one[layer] !== undefined))
  return Object.fromEntries(
    layers.map((layer) => [layer, times.reduce((sum, one) => sum + (one[layer] ?? 0), 0)]),
  )
}

/** One step that took as long as all of them, as if they had run without a pause in between */
function joined(steps: PassedStep[]): PassedStep {
  return {
    ...steps[0]!,
    durationMs: covered(steps.map((step) => [step.startMs, step.startMs + step.durationMs])),
    layers: sumOf(steps.map((step) => step.layers)),
    serviceLayers: sumOf(steps.map((step) => step.serviceLayers)),
  }
}

/** Only the first ones stay apart, and the others become one for each step around them */
export function fewerSteps(steps: PassedStep[]) {
  if (steps.length <= MAX_STEPS) return steps
  const groups = Map.groupBy(steps.slice(MAX_STEPS), ({ parentSpanId, service, instance }) =>
    [parentSpanId, service, instance].join('\0'),
  )
  return [...steps.slice(0, MAX_STEPS), ...[...groups.values()].slice(0, MAX_STEPS).map(joined)]
}
