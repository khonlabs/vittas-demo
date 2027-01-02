import type { RouteCompare } from '@vittas/contracts'
import { MIN_SAMPLES } from '@vittas/core/compare'
import { percent, times } from './format'
import type { Tone } from './tone'

type Verdict = RouteCompare['verdict']

/** order: what hurts users more comes first. */
export const VERDICT: Record<Verdict, { tone: Tone; order: number }> = {
  errors: { tone: 'critical', order: 0 },
  slower: { tone: 'warn', order: 1 },
  faster: { tone: 'good', order: 2 },
  same: { tone: 'neutral', order: 3 },
  unsure: { tone: 'neutral', order: 4 },
}

/** What a deploy did to one route, in words that also fit after "is". On its own it starts with a capital. */
export function describeChange({ verdict, before, after }: RouteCompare) {
  switch (verdict) {
    case 'errors':
      return `failing ${percent(after.errorRate)} of requests`
    case 'slower':
      return `${times(after.p95 / before.p95)} slower`
    case 'faster':
      return `${times(before.p95 / after.p95)} faster`
    case 'same':
      return 'about the same'
    case 'unsure':
      return Math.min(before.count, after.count) < MIN_SAMPLES
        ? 'too quiet to compare'
        : 'too uneven to compare'
  }
}

export const byImpact = (a: RouteCompare, b: RouteCompare) =>
  VERDICT[a.verdict].order - VERDICT[b.verdict].order || b.after.p95 - a.after.p95
