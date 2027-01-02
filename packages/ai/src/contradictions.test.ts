import { describe, expect, test } from 'bun:test'
import { contradictionsIn } from './contradictions'
import type { Facts } from './facts'
import { errorFacts, regressionFacts } from './test-facts'

const contradictionsWith = (facts: Facts) => (text: string) => contradictionsIn(text, facts.evidence, facts)

describe('before and after', () => {
  const found = contradictionsWith(regressionFacts())

  test.each([
    'The p95 went from 58 ms to 328 ms',
    'It takes 328 ms now, up from 58 ms',
    'The p95 was 58 ms before and is 328 ms since the deploy',
    'The p95 reached 328 ms, compared to 58 ms before the deploy',
    'Failed requests rose from 0.2% to about 16%',
    'It normally waits 278 ms and now waits 3.96 s',
    'The wait grew from 278 ms to almost 4 seconds',
    'It is slower by 270 ms',
    'The p95 of 328 ms is 5.7 times more than before',
  ])('pass where the evidence has them: %s', (text) => {
    expect(found(text)).toEqual([])
  })

  test.each([
    'The p95 went from 328 ms to 58 ms',
    'It takes 58 ms now, up from 328 ms',
    'The p95 was 328 ms before the deploy',
    'The p95 reached 58 ms',
    'Failed requests rose from 16.3% to 0.2%',
    'It normally waits 3.96 s',
    'The p95 rose to 270 ms',
  ])('fail when they are swapped: %s', (text) => {
    expect(found(text)).not.toEqual([])
  })
})

describe('the direction', () => {
  const found = contradictionsWith(regressionFacts())

  test.each([
    'The route got slower after the deploy',
    'Performance dropped after the deploy',
    'This is a clear decrease in performance',
    'The code falls back to a slow query',
  ])('passes when it got worse in the evidence too: %s', (text) => {
    expect(found(text)).toEqual([])
  })

  test.each([
    'The route got faster after the deploy',
    'The p95 dropped after the deploy',
    'Fewer requests fail, so the error rate improved',
  ])('fails when the evidence went the other way: %s', (text) => {
    expect(found(text)).not.toEqual([])
  })

  test('is not checked when nothing was measured twice', () => {
    expect(contradictionsWith(errorFacts())('The connection was dropped and the request fell over')).toEqual(
      [],
    )
  })
})

describe('a denial', () => {
  test.each([
    ['Cannot read properties of undefined', 'The coupon may not be loaded'],
    ['Cannot read properties of undefined', 'The code can not read the properties'],
    ['Connection is not available', 'No connection is available'],
    ['Cannot read properties of undefined', 'It probably fails because nothing checks the coupon'],
    ['Connection refused', 'It is not clear whether the server is up'],
    ['column "total" does not exist', 'The column does not exist'],
  ])('passes as a guess or when "%s" says the same: %s', (message, text) => {
    expect(contradictionsWith(errorFacts({ message }))(text)).toEqual([])
  })

  test.each([
    'The error is not in `UsersService.create`',
    'The request did not fail',
    'The coupon is not undefined',
    'No request failed',
  ])('fails when nothing in the evidence says so: %s', (text) => {
    expect(
      contradictionsWith(errorFacts({ message: 'Cannot read properties of undefined' }))(text),
    ).not.toEqual([])
  })
})

describe('the suspected deploy', () => {
  const inChangedFile = contradictionsWith(errorFacts())
  const elsewhere = contradictionsWith(errorFacts({ file: 'src/mail.ts' }))
  const withoutSuspect = contradictionsWith(errorFacts({ isSuspect: false }))

  test('is the cause when it changed the file that failed', () => {
    expect(inChangedFile('The deploy of `v1.1.0` changed the file that failed, which confirms it')).toEqual(
      [],
    )
  })

  test('is only a suspect when it did not change a file of the stack trace', () => {
    expect(elsewhere('The deploy of `v1.1.0` may have caused this')).toEqual([])
    expect(elsewhere('The deploy did not change this code')).toEqual([])
    expect(elsewhere('This is definitely caused by the deploy')).not.toEqual([])
    expect(elsewhere('The deploy changed the code that failed')).not.toEqual([])
  })

  test('can not be made up when the evidence has none', () => {
    expect(withoutSuspect('Nothing links the error to a deploy')).toEqual([])
    expect(withoutSuspect('The request to `POST /deploys` failed')).toEqual([])
    for (const text of [
      'The last deploy broke this',
      'The new version has a bug',
      'It started with the deploy',
    ])
      expect(withoutSuspect(text)).not.toEqual([])
  })

  test('is not confused with the version that it replaced', () => {
    expect(inChangedFile('It started when `v1.1.0` replaced `v1.0.0`')).toEqual([])
    expect(inChangedFile('It was fine before, on the previous version `v1.0.0`')).toEqual([])
    expect(inChangedFile('The deploy from v1.0.0 to v1.1.0 may have caused it')).toEqual([])
    expect(inChangedFile('The deploy of `v1.0.0` may have caused it')).not.toEqual([])
    expect(inChangedFile('The change was introduced in v1.0.0')).not.toEqual([])
  })
})
