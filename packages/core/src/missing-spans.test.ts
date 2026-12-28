import { expect, test } from 'bun:test'
import { missingFrom } from './missing-spans'
import type { Span } from './span'

const span = (spanId: string, parentSpanId: string | null, patch: Partial<Span> = {}) =>
  ({
    spanId,
    parentSpanId,
    service: 'api',
    kind: 'internal',
    layer: 'provider',
    attributes: {},
    ...patch,
  }) as Span
const request = span('request', null, { kind: 'server', layer: 'request' })
const call = (parent: string) => span('call', parent, { kind: 'client', layer: 'external' })

test.each([
  ['nothing, when every step is there', [request, span('step', 'request')], 'nothing'],
  ['the step around it, when only the inner one is there', [span('step', 'request')], 'parent'],
  [
    'no step around it when the app has ended, only for other services',
    [span('step', 'request'), span('uncaught', 'step', { attributes: { 'fw.uncaught': 'true' } })],
    'service',
  ],
  ['the other service, when it has not answered a call', [request, call('request')], 'service'],
  [
    'nothing, when a request put work in a queue, because that work can start at any time',
    [request, span('add', 'request', { kind: 'producer', layer: 'external' })],
    'nothing',
  ],
])('a trace waits for %s', (_, spans, missing) => expect(missingFrom(spans)).toBe(missing as never))

test('a step that arrives after its request waits for nothing, unless it can be of a job or a service that still runs', () => {
  const step = [span('step', 'request')]
  expect(missingFrom(step, { rootSeen: true, complete: true })).toBe('nothing')
  expect(missingFrom(step, { rootSeen: true, complete: false })).toBe('parent')
  expect(missingFrom([call('request')], { rootSeen: true, complete: true })).toBe('service')
})
