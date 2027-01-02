import { monitorEventLoopDelay } from 'node:perf_hooks'
import { RUNTIME_METRICS, type RuntimeMetric } from '@vittas/semantics'
import { measureGarbageCollection } from './garbage-collection'
import { gauge } from './metrics'
import { measurePools } from './pools'
import { usableProcessors } from './processors'

/** How often the event loop is asked whether it is on time. The measured delay includes this. */
const RESOLUTION_MS = 20
const NANOS_PER_MS = 1e6

/** The share of the processors that this process may use, since the last time it was asked. 1 means that it is short of them. */
function cpuMeter() {
  let used = process.cpuUsage()
  let at = performance.now()
  return () => {
    const { user, system } = process.cpuUsage(used)
    const elapsedMs = performance.now() - at
    used = process.cpuUsage()
    at = performance.now()
    return Math.min((user + system) / 1000 / elapsedMs / usableProcessors(), 1)
  }
}

/** While the event loop is busy with one thing, every other request has to wait. No trace shows that wait. */
function eventLoopMeter() {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  delay.enable()
  return () => {
    const ms = delay.percentile(99) / NANOS_PER_MS - RESOLUTION_MS
    delay.reset()
    return Math.max(ms, 0) / 1000
  }
}

const measure = ({ name, ...options }: RuntimeMetric, read: () => number) => gauge(name, read, options)

/** What a slow request cannot tell about itself, because the whole process is short of something */
export function measureRuntime() {
  measure(RUNTIME_METRICS.memory, () => process.memoryUsage.rss())
  measure(RUNTIME_METRICS.cpu, cpuMeter())
  measure(RUNTIME_METRICS.eventLoopDelay, eventLoopMeter())
  measureGarbageCollection()
  measurePools()
}
