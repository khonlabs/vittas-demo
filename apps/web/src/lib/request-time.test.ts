import { expect, test } from 'bun:test'
import { timeInWords } from './request-time'

test('a stream is described by when it was answered and how long it stayed open', () => {
  expect(timeInWords({ duration: 80, openFor: null })).toBe('took 80 ms')
  expect(timeInWords({ duration: 40, openFor: 295_000 })).toBe('answered in 40 ms, then open for 4 min 55 s')
})

test('a stream of plain OpenTelemetry does not say that it was answered in 0 ms, because nobody knows', () =>
  expect(timeInWords({ duration: 0, openFor: 295_000 })).toBe('open for 4 min 55 s'))

test('an answer of a stream that was complete at once reads like any other', () =>
  expect(timeInWords({ duration: 90, openFor: 0.2 })).toBe('took 90 ms'))
