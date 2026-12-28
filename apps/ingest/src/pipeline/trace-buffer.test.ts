import { expect, test } from 'bun:test'
import type { EarlierParts, Span } from '@vittas/core'
import { type CompleteTrace, TraceBuffer } from './trace-buffer'

const span = (
  traceId: string,
  spanId = 'root',
  parentSpanId: string | null = null,
  patch: Partial<Span> = {},
) =>
  ({
    traceId,
    spanId,
    parentSpanId,
    name: 'step',
    kind: 'internal',
    layer: 'provider',
    statusMessage: '',
    attributes: {},
    exceptions: [],
    ...patch,
  }) as Span

const WAITS = { idleMs: 100, serviceWaitMs: 300, maxAgeMs: 1000 }

/** `earlier` says what parts of every trace that were passed on before had */
const setup = (earlier?: EarlierParts) => {
  const done: CompleteTrace[] = []
  const buffer = new TraceBuffer(WAITS, {
    earlierParts: () => earlier,
    onComplete: (trace) => done.push(trace),
  })
  return { done, buffer }
}
/** When a trace is passed on if no new spans ever arrive */
const waitOf = (spans: Span[], earlier?: EarlierParts) => {
  const { buffer, done } = setup(earlier)
  buffer.add('p', spans, 0)
  for (let now = 0; ; now += 50) {
    buffer.flush(now)
    if (done.length > 0) return now
  }
}

test('waits until no new spans arrive, then passes on the whole trace', () => {
  const { buffer, done } = setup()
  buffer.add('p', [span('a')], 0)
  buffer.add('p', [span('a', 'child', 'root')], 80)
  buffer.flush(150)
  expect(done).toHaveLength(0)
  buffer.flush(180)
  expect(done.map((t) => t.spans.length)).toEqual([2])
  expect(buffer.bytes).toBe(0)
})

test('waits as long as the evidence says something is missing', () => {
  const server = { kind: 'server', layer: 'request' } as const
  const call = { kind: 'client', layer: 'external' } as const
  const root = span('a', 'root', null, server)
  expect(waitOf([root])).toBe(100)
  // The caller or the downstream service sends in a different batch
  expect(waitOf([span('a', 'orders', 'gateway-call', server)])).toBe(300)
  expect(waitOf([root, span('a', 'call', 'root', call)])).toBe(300)
  const answered = span('a', 'orders', 'call', server)
  expect(waitOf([root, span('a', 'call', 'root', call), answered])).toBe(100)
  // The guard ended before the request, so the request is still running
  const guard = span('a', 'guard', 'root')
  expect(waitOf([guard])).toBe(1000)
  // An error ended the app while the request was running, so the request never arrives
  const crash = span('a', 'crash', 'root', { attributes: { 'fw.uncaught': 'true' } })
  expect(waitOf([guard, crash])).toBe(300)
  // The request was passed on already, so it doesn't arrive again
  expect(waitOf([guard], { rootSeen: true, complete: true })).toBe(100)
})

test('the same trace id in different projects does not mix', () => {
  const { buffer, done } = setup()
  buffer.add('p', [span('a')])
  buffer.add('q', [span('a')])
  buffer.drain()
  expect(done.map((t) => t.projectId)).toEqual(['p', 'q'])
})

test('what waits is counted by how large it is, until it is passed on', () => {
  const { buffer } = setup()
  buffer.add('p', [span('a')], 0)
  expect(buffer.bytes).toBeLessThan(1_000)
  const text = 'x'.repeat(10_000)
  const process = { host: '', runtime: '', uptimeMs: 0 }
  const exceptions = [{ type: 'Error', message: text, stacktrace: text, process }]
  buffer.add('p', [span('b', '1', null, { attributes: { query: text }, exceptions })], 0)
  expect(buffer.bytes).toBeGreaterThan(30_000)
  buffer.flush(100)
  expect(buffer.bytes).toBe(0)
})

test('a trace that never ends is passed on at the maximum age', () => {
  const { buffer, done } = setup()
  buffer.add('p', [span('a')], 0)
  buffer.add('p', [span('a')], 990)
  buffer.flush(1000)
  expect(done).toHaveLength(1)
})
