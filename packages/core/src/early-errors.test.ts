import { describe, expect, test } from 'bun:test'
import { followErrors, type StoredStep } from './early-errors'

const step = (spanId: string, parentSpanId: string | null, patch: Partial<StoredStep> = {}): StoredStep => ({
  spanId,
  parentSpanId,
  service: 'worker',
  instance: '',
  startMs: 0,
  durationMs: 300_000,
  failed: false,
  statusMessage: '',
  attributes: {},
  ...patch,
})
const job = (patch: Partial<StoredStep> = {}) => step('job', null, patch)
/** A step of the job that failed after a minute with the error that it has the name of */
const broken = (spanId: string, parentSpanId = 'job') =>
  step(spanId, parentSpanId, { startMs: 60_000, durationMs: 10, failed: true, statusMessage: spanId })
const errorIn = (spanId: string, message = spanId) => ({ spanId, type: 'Error', message })

/** What each error did, by its message */
const impactsOf = (...given: Parameters<typeof followErrors>) =>
  Object.fromEntries(followErrors(...given).map(({ error, impact }) => [error.message, impact]))

test('an error of a job that went well was handled, and belongs to that job', () => {
  const steps = [broken('import row'), step('batch', 'job'), broken('send mail', 'batch')]
  const found = followErrors([errorIn('import row'), errorIn('send mail')], steps, [job()])
  expect(found.map(({ request, impact }) => [request.spanId, impact])).toEqual([
    ['job', 'handled'],
    ['job', 'handled'],
  ])
})

describe('of the errors of a job that failed', () => {
  test('the one that ended it failed it, and those before it were handled', () => {
    const ending = step('save', 'job', { startMs: 299_990, durationMs: 10, failed: true })
    const steps = [job({ failed: true, statusMessage: 'save' }), broken('import row'), ending]
    const errors = [errorIn('import row'), errorIn('save')]
    expect(impactsOf(errors, steps, [job({ failed: true })])).toEqual({
      'import row': 'handled',
      save: 'failed',
    })
  })

  test('the one that it kept and threw minutes later failed it', () => {
    const steps = [job({ failed: true, statusMessage: 'save' }), broken('save'), broken('import row')]
    expect(impactsOf([errorIn('save'), errorIn('import row')], steps, [job({ failed: true })])).toEqual({
      save: 'failed',
      'import row': 'handled',
    })
  })

  test('every one counts as its reason when none is known', () => {
    const errors = [errorIn('a'), errorIn('b')]
    expect(impactsOf(errors, [broken('a'), broken('b')], [job({ failed: true })])).toEqual({
      a: 'failed',
      b: 'failed',
    })
  })
})

test('an error belongs to the innermost request around it, and not to the job that called it', () => {
  const call = step('call', 'job')
  const request = step('request', 'call', { service: 'shop', failed: true })
  const errors = [errorIn('query')]
  const [found] = followErrors(errors, [call, broken('query', 'request')], [job(), request])
  expect(found).toMatchObject({ request, impact: 'failed' })
})

test('an error is left out while the job around it runs, and when a step between them is missing', () => {
  const requests = [step('queued it', null)]
  const steps = [broken('import row', 'job'), broken('lost', 'never stored'), broken('startup', '')]
  const errors = [errorIn('import row'), errorIn('lost'), errorIn('startup'), errorIn('not kept')]
  expect(followErrors(errors, steps, requests)).toEqual([])
})

test('steps that are inside each other lead nowhere', () => {
  expect(followErrors([errorIn('a')], [broken('a', 'b'), broken('b', 'a')], [job()])).toEqual([])
})
