import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { context, createContextKey, trace } from '@opentelemetry/api'
import { LoggerProvider } from '@opentelemetry/sdk-logs'
import { RequestSpan, sendContext, startJob, startStep } from '../src'
import { contexts } from '../src/contexts'
import { Exemplars } from '../src/exemplars'
import { CleaningLogProcessor } from '../src/logs'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

/** Lets time pass without waiting for it */
let passed = 0
const clock = performance.now.bind(performance)
const pass = (ms: number) => void (passed += ms)
beforeEach(() => void spyOn(performance, 'now').mockImplementation(() => clock() + passed))
afterEach(() => spyOn(performance, 'now').mockRestore())

const names = (spans: { name: string }[]) => spans.map(({ name }) => name)
const call = (name: string) => startStep({ name, layer: 'external', native: 'test' })?.end()

/** Runs `work` in a request or a job, and returns how to end that and how to go on in the same context */
const ENTRIES = {
  request(work: () => void) {
    const request = new RequestSpan(new Request('http://localhost/orders'), 'test')
    contexts.with(request.context, work)
    return () => request.end({ status: 200 })
  },
  job(work: () => void) {
    const job = startJob({ name: 'nightly', native: 'test' })!
    job.run(work)
    return () => job.end()
  },
}

describe.each(['request', 'job'] as const)('work that a %s has left behind', (kind) => {
  /** The calls that were measured of those that `leave` makes later, in the context that it runs in */
  async function measured(leave: () => () => void) {
    let goOn = () => {}
    const spans = await recorder.inRequest(() => {
      const end = ENTRIES[kind](() => void (goOn = contexts.bind(contexts.active(), leave())))
      end()
      goOn()
    })
    return names(spans).filter((name) => name !== 'nightly' && !name.startsWith('GET'))
  }

  test('belongs to it when it starts soon, such as an email or a job for a queue', async () => {
    const later = () => {
      pass(2_000)
      call('send email')
    }
    expect(await measured(() => later)).toEqual(['send email'])
  })

  test('is not a part of it anymore when it starts later', async () => {
    const later = () => {
      pass(6_000)
      call('refresh prices')
    }
    expect(await measured(() => later)).toEqual([])
  })

  test('cannot stay by starting again and again from a step that just ended', async () => {
    const refresh = () => {
      const step = startStep({ name: 'refresh', layer: 'provider', native: 'test' })
      const again = contexts.bind(step?.context ?? contexts.active(), refresh)
      step?.end()
      pass(2_000)
      if (passed < 60_000) again()
    }
    passed = 0
    expect(await measured(() => refresh)).toEqual(['refresh', 'refresh', 'refresh'])
  })

  test('is followed to its end when it has a step that goes on', async () => {
    const work = () => {
      const step = startStep({ name: 'make report', layer: 'provider', native: 'test' })!
      for (const part of ['read orders', 'draw', 'save']) {
        pass(7_000)
        // The one in between has ended, but not what it is a part of
        const inner = step.run(() => startStep({ name: part, layer: 'provider', native: 'test' }))!
        inner.end()
        pass(7_000)
        inner.run(() => call(`${part} in the background`))
      }
      step.end()
    }
    expect(await measured(() => work)).toEqual([
      'read orders',
      'read orders in the background',
      'draw',
      'draw in the background',
      'save',
      'save in the background',
      'make report',
    ])
  })

  test('is let go of when its step turns out to have no end', async () => {
    const loop = () => {
      const step = startStep({ name: 'poll', layer: 'provider', native: 'test' })!
      step.run(() => {
        for (let minute = 0; minute < 60; minute++) {
          call('ask for messages')
          pass(60_000)
        }
      })
    }
    expect(await measured(() => loop)).toHaveLength(10)
  })
})

test('a request that is still open keeps its work, however long ago the step around that ended', async () => {
  const spans = await recorder.inRequest(() => {
    const request = new RequestSpan(new Request('http://localhost/events'), 'test')
    contexts.with(request.context, () => {
      const handler = startStep({ name: 'handler', layer: 'handler', native: 'test' })!
      handler.end()
      pass(3_600_000)
      handler.run(() => call('read events'))
    })
    request.end({ status: 200 })
  })
  expect(names(spans)).toEqual(['handler', 'read events', 'GET'])
})

describe('long after a request', () => {
  /** Runs `work` in the context that a timer of a request still has when it is long over */
  async function longAfter(work: () => void) {
    const spans = await recorder.inRequest(() => {
      const request = new RequestSpan(new Request('http://localhost/orders'), 'test')
      const inside = request.context.setValue(TENANT, 'acme')
      request.end({ status: 200 })
      pass(60_000)
      contexts.with(inside, work)
    })
    return spans.filter(({ name }) => name !== 'GET')
  }
  const TENANT = createContextKey('tenant')

  test('a line in the log belongs to no request', async () => {
    const lines: { spanContext?: unknown }[] = []
    const processor = new CleaningLogProcessor({ add: (line) => void lines.push(line) })
    const logger = new LoggerProvider({ processors: [processor] }).getLogger('shop')
    await longAfter(() => logger.emit({ body: 'prices are new', context: contexts.active() }))
    expect(lines).toHaveLength(1)
    expect(lines[0]!.spanContext).toBeUndefined()
  })

  test('what is measured and what is sent to others belongs to no request', async () => {
    const exemplars = new Exemplars()
    let sent = {}
    await longAfter(() => {
      exemplars.add('orders', 1, contexts.active())
      sent = sendContext()
    })
    expect(exemplars.take().size).toBe(0)
    expect(sent).toEqual({})
  })

  test('a span of the app begins a trace, and what the app keeps in the context is still there', async () => {
    let tenant: unknown
    const [span] = await longAfter(() => {
      tenant = context.active().getValue(TENANT)
      trace.getTracer('app').startSpan('refresh').end()
    })
    expect(tenant).toBe('acme')
    expect(span!.parentSpanContext).toBeUndefined()
  })
})
