import { afterAll, afterEach, expect, setSystemTime, test } from 'bun:test'
import { hrTimeToMilliseconds } from '@opentelemetry/core'
import { RequestSpan, startStep } from '../src'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)
afterEach(() => {
  setSystemTime()
})

test.each([-3_600_000, 5_000])(
  'requests and steps are as long as they took when the system clock moves by %d ms while they run',
  async (moved) => {
    const spans = await recorder.inRequest(() => {
      const request = new RequestSpan(new Request('http://localhost/orders'), 'test')
      const step = startStep({ name: 'step', layer: 'handler', native: 'test' })!
      setSystemTime(Date.now() + moved)
      step.end()
      request.end({ status: 200 })
      // Too short to be sent until it fails, so its span is made at the end
      const short = startStep({ name: 'short', layer: 'handler', native: 'test', notableMs: 60_000 })!
      setSystemTime(Date.now() + moved)
      short.end(new Error('down'))
    })
    expect(spans.map(({ name }) => name)).toEqual(['step', 'GET', 'short'])
    for (const { duration } of spans) expect(hrTimeToMilliseconds(duration)).toBeWithin(0, 100)
  },
)
