import type { BreakdownMeasure, Traffic } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { Change } from '~/components/stats'
import { bytes, int, ms, percent, rate } from '~/lib/format'
import { MEASURES, totalTransfer } from '~/lib/measures'
import { useSpeedName } from '~/lib/speeds'
import { WORK } from '~/lib/work'

type MeasureNumberProps = { measure: BreakdownMeasure; traffic: Traffic }

/** One of the numbers of a period: what it is, how much, and how it compares with the period before. */
export function MeasureNumber({ measure, traffic }: MeasureNumberProps) {
  const { value, detail, change } = useNumber(measure, traffic)
  return (
    <>
      <span className="block text-xs">
        {measure === 'count' ? WORK[traffic.work].label : MEASURES[measure].label}
      </span>
      <span className="mt-1 block text-2xl leading-tight font-semibold tracking-tight tabular-nums">
        {value}
      </span>
      <span className="mt-1.5 block text-xs text-muted-foreground tabular-nums">{detail}</span>
      {change && <span className="block text-xs text-muted-foreground tabular-nums">{change}</span>}
    </>
  )
}

type MeasureText = { value: string; detail: ReactNode; change?: ReactNode }

/** 0% and 0 ms would look like an app that does well. */
const NO_REQUESTS: MeasureText = { value: 'No data', detail: 'No requests in this period' }

function useNumber(measure: BreakdownMeasure, traffic: Traffic): MeasureText {
  const nameOf = useSpeedName()
  const { stats, previous, minutes } = traffic
  const changes = previous?.changes
  switch (measure) {
    case 'count':
      return {
        value: int(stats.count),
        detail: rate(stats.count, minutes),
        change: changes && <Change direction={changes.count} before={previous.count} format={int} />,
      }
    case 'errorRate':
      if (stats.errorRate === null) return NO_REQUESTS
      return {
        value: percent(stats.errorRate),
        detail: `${int(Math.round(stats.errorRate * stats.count))} failed`,
        change: changes && (
          <Change
            direction={changes.errorRate}
            before={previous.errorRate}
            upIs="critical"
            format={percent}
          />
        ),
      }
    case 'p95':
      if (stats.p95 === null || stats.p50 === null) return NO_REQUESTS
      return {
        value: ms(stats.p95),
        detail: `${nameOf('p95')}. ${nameOf('p50')} is ${ms(stats.p50)}`,
        change: changes && <Change direction={changes.p95} before={previous.p95} upIs="warn" format={ms} />,
      }
    case 'sentBytes': {
      if (stats.count === 0) return NO_REQUESTS
      const { sent, received, measured } = totalTransfer(traffic)
      return measured > 0
        ? { value: bytes(sent + received), detail: `${bytes(sent)} sent, ${bytes(received)} received` }
        : { value: 'Unknown', detail: "Your app doesn't say how big its answers are" }
    }
  }
}
