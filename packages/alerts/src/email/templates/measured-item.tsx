import type { Evidence } from '@vittas/contracts'
import { count, ms, percent } from '@vittas/core'
import { cut } from '../../message'
import { Item } from './layout'

type MetricEvidence = Extract<Evidence, { type: 'metric' }>

function metricLabel({ metric, label }: MetricEvidence) {
  switch (metric) {
    case 'p95':
      return 'Slowest 5% of requests'
    case 'error_rate':
      return 'Failed requests'
    case 'layer_time':
      return `Average time in the ${label} layer`
  }
}

function Metric({ item }: { item: MetricEvidence }) {
  const { unit, before, after, sampleSize } = item
  const show = unit === 'ms' ? ms : percent
  return (
    <Item
      title={metricLabel(item)}
      note={`Was ${show(before)} on ${count(sampleSize.before, 'request')}. Now measured on ${count(sampleSize.after, 'request')}.`}
      value={show(after)}
    />
  )
}

/** One measurement behind an issue, in the words of its page. The deploy has a part of its own. */
export function MeasuredItem({ item }: { item: Evidence }) {
  switch (item.type) {
    case 'metric':
      return <Metric item={item} />
    case 'span':
      return <Item title={`This step took ${ms(item.durationMs)}`} note={cut(item.label)} />
    case 'repeated_query':
      return (
        <Item
          title={`Same query ${count(item.count, 'time')} in one request, ${ms(item.totalMs)} in total`}
          note={cut(item.statement)}
        />
      )
    case 'exception':
      return (
        <Item
          title={item.exceptionType + (item.count === null ? '' : `, ${count(item.count, 'time')}`)}
          note={cut(item.message)}
        />
      )
    case 'dependency':
      return (
        <Item
          title={`${percent(item.share)} of the request is spent waiting for ${item.target}`}
          note={`A typical request waits ${ms(item.typicalMs)}. Measured on ${count(item.sampleSize, 'request')}.`}
        />
      )
    case 'deployment':
      return null
  }
}
