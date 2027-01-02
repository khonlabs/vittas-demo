import { expect, test } from 'bun:test'
import { type Answer, answeredMsOf, isOpenEnded } from './open-ended'

type Examples = {
  openEndedTypes: string[]
  otherTypes: (string | null)[]
  answers: (Answer & { name: string; answeredMs: number | null })[]
}
const examples: Examples = await Bun.file(`${import.meta.dir}/../../../sdks/open-ended.json`).json()

test.each(examples.openEndedTypes)('an answer of the type %s is open-ended', (type) =>
  expect(isOpenEnded(200, type)).toBe(true),
)

test.each(examples.otherTypes)('the caller waits for the end of an answer of the type %s', (type) =>
  expect(isOpenEnded(200, type)).toBe(false),
)

test.each(examples.answers)('when an answer began: $name', ({ answeredMs, ...seen }) =>
  expect(answeredMsOf(seen)).toBe(answeredMs),
)

test('the type is also found in the list that OpenTelemetry makes of a header', () => {
  expect(isOpenEnded(200, '["text/event-stream; charset=utf-8"]')).toBe(true)
})

test('a long header that is no type is read at once', () => {
  const start = performance.now()
  expect(isOpenEnded(200, '+'.repeat(200_000))).toBe(false)
  expect(performance.now() - start).toBeLessThan(200)
})
