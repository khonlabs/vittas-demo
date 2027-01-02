import { expect, test } from 'bun:test'
import { NO_EARLIER_PARTS, withSpanIds } from './earlier-parts'
import { awaitingService, missingFrom } from './missing-spans'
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
const call = (parent: string, id = 'call') => span(id, parent, { kind: 'client', layer: 'external' })
const answer = (parent: string) =>
  span('answer', parent, { kind: 'server', layer: 'request', service: 'orders' })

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
    'the other service, when all that is known of the call is how it connected',
    [request, call('request'), span('connect', 'call')],
    'service',
  ],
  [
    'nothing, when two libraries measured the same call and the inner one has its answer',
    [request, call('request'), call('call', 'inner'), answer('inner')],
    'nothing',
  ],
  [
    'nothing, when a request put work in a queue, because that work can start at any time',
    [request, span('add', 'request', { kind: 'producer', layer: 'external' })],
    'nothing',
  ],
])('a trace waits for %s', (_, spans, missing) => expect(missingFrom(spans)).toBe(missing as never))

const passedOn = (...spanIds: string[]) => ({
  ...NO_EARLIER_PARTS,
  startSeen: true,
  spanIds: withSpanIds(NO_EARLIER_PARTS.spanIds, spanIds),
})

test('a step that arrives after its request waits for nothing, unless it can be of a job or a service that still runs', () => {
  const step = [span('step', 'request')]
  expect(missingFrom(step, passedOn('request'))).toBe('nothing')
  expect(missingFrom(step, { ...passedOn('request'), allAnswered: false })).toBe('parent')
  expect(missingFrom(step, { ...passedOn('request'), startSeen: false })).toBe('parent')
  expect(missingFrom([call('request')], passedOn('request'))).toBe('service')
})

test('a request waits for whoever called it, unless that was passed on before', () => {
  expect(missingFrom([answer('call')], passedOn('call'))).toBe('nothing')
  expect(missingFrom([answer('call of a browser')], passedOn('call'))).toBe('service')
})

test('what waits for another service does so with all that is above and below it', () => {
  const spans = [
    span('handler', 'request'),
    call('handler'),
    span('query', 'handler'),
    span('guard', 'request'),
    answer('call of a service that has not sent yet'),
    span('step of the answer', 'answer'),
    span('queued', 'guard', { kind: 'producer', layer: 'external' }),
  ]
  const waiting = (isRecent: (span: Span) => boolean) =>
    [...awaitingService(spans, isRecent)].map((one) => one.spanId).toSorted()
  expect(waiting(() => true)).toEqual(['answer', 'call', 'handler', 'query', 'step of the answer'])
  expect(waiting((one) => one.spanId === 'answer')).toEqual(['answer', 'step of the answer'])
  expect(waiting((one) => one.spanId === 'query')).toEqual([])
})
