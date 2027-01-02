import type { Issue } from '@vittas/contracts'
import { ms, percent, times } from './format'

/** How much an issue hurts, in a number and what it means. Null when nothing was measured that says it. */
export function impactOf({ evidence }: Pick<Issue, 'evidence'>): { value: string; note: string } | null {
  for (const item of evidence)
    switch (item.type) {
      case 'metric':
        if (item.metric === 'error_rate')
          return { value: percent(item.after), note: 'of requests failed when it began' }
        if (item.metric === 'p95' && item.before > 0)
          return { value: times(item.after / item.before), note: 'slower when it began' }
        break
      case 'repeated_query':
        // The title says how often it runs in a typical request. This is about the one in the evidence.
        return { value: ms(item.totalMs), note: 'spent in one request' }
      case 'dependency':
        return { value: percent(item.share), note: 'of the time is waiting' }
      case 'exception':
      case 'deployment':
      case 'span':
        break
    }
  return null
}
