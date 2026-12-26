import { PerformanceObserver } from 'node:perf_hooks'
// Not `{ GCProfiler }`, because a Bun without it would refuse to start the app
import v8 from 'node:v8'
import { RUNTIME_ATTRIBUTES, RUNTIME_METRICS } from '@vitthas/semantics'
import { histogram } from './metrics'
import { safely } from './safely'

/** Node.js has a number for each kind of collection. Bun has a name, the one that V8 would use. */
const TYPES: Record<string | number, string> = {
  1: 'minor',
  4: 'major',
  8: 'incremental',
  16: 'weakcb',
  Scavenge: 'minor',
  MarkSweepCompact: 'major',
}

/** Most collections take about a millisecond, and one that an app suffers from takes hundreds */
const BUCKETS_S = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5]

/** Bun keeps a text of 1 KB for every collection until it is asked, and a busy app has hundreds in a second */
const ASK_BUN_MS = 1_000

type Report = (type: string | number, ms: number) => void

function observeNode(report: Report) {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & { detail: { kind: number } })[])
      report(entry.detail.kind, entry.duration)
  })
  observer.observe({ entryTypes: ['gc'] })
}

function observeBun(report: Report) {
  const profiler = new v8.GCProfiler()
  profiler.start()
  const ask = () => {
    const { statistics } = profiler.stop()
    profiler.start()
    for (const { gcType, cost } of statistics) report(gcType, cost / 1000)
  }
  setInterval(() => safely(ask), ASK_BUN_MS).unref()
}

/** An app that runs short of memory frees it over and over, and has less and less time for requests */
export function measureGarbageCollection() {
  const { name, ...options } = RUNTIME_METRICS.garbageCollection
  const duration = histogram(name, { ...options, advice: { explicitBucketBoundaries: BUCKETS_S } })
  const report: Report = (type, ms) =>
    duration.record(ms / 1000, { [RUNTIME_ATTRIBUTES.collection]: TYPES[type] ?? String(type) })
  if (PerformanceObserver.supportedEntryTypes.includes('gc')) observeNode(report)
  else if (v8.GCProfiler) observeBun(report)
}
