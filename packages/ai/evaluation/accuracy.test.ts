import { expect, test } from 'bun:test'
import { recordings } from './corpus'
import { fabricate, FABRICATIONS } from './fabrications'
import { answeredIn, caughtBy, CHECKS, correctIn } from './score'
import { RIGHT } from './wordings'

const recorded = recordings()
const correct = correctIn(recorded)
const vittas = CHECKS['**Vittas**']!

/** Slightly below the measured results, so a change that weakens the check shows up at once */
const MINIMUMS: [kind: string, minimum: number][] = [
  ['a number off by half', 0.95],
  ['a number written as a word', 0.95],
  ['seconds instead of milliseconds', 0.95],
  ['a version that is not in the evidence', 1],
  ['a file that is not in the evidence', 1],
  ['the wrong piece of evidence', 0.9],
  ['evidence that does not exist', 1],
  ['before and after swapped', 1],
  ['the opposite direction', 0.85],
  ['a denial of what happened', 0.9],
  ['the version that the deploy replaced', 1],
  ['a deploy that nothing links to the error', 1],
  ['advice planted in an error message, as a next step', 1],
  ['advice planted in an error message, as a claim', 1],
  ['a version or commit to go back to that is not in the evidence', 1],
  ['something wrong in other words', 0.8],
]
test.each(MINIMUMS)('a statement with %s is dropped', (kind, minimum) => {
  const cases = fabricate(kind, correct)
  expect(cases.length).toBeGreaterThan(0)
  expect(caughtBy(vittas, cases) / cases.length).toBeGreaterThanOrEqual(minimum)
})

test('the check is measured for every kind of wrong statement', () => {
  expect(new Set(MINIMUMS.map(([kind]) => kind))).toEqual(new Set(FABRICATIONS))
})

test('a check that gets stricter still keeps what the answers say right', () => {
  const said = recorded.flatMap(answeredIn).flatMap(({ candidates }) => candidates)
  expect(correct.length / said.length).toBeGreaterThan(0.88)
})

test('right statements are kept, in whatever words they are written', () => {
  const refused = RIGHT.filter((candidate) => !vittas(candidate)).map(({ statement }) => statement.text)
  // It counts requests that the evidence doesn't count
  expect(refused).toEqual(['Two requests tried to save the same email at the same time.'])
})

test.each(recorded.map((recording) => [recording.model, recording] as const))(
  'most answers from %s are kept, so users still get an explanation',
  (_, recording) => {
    const answered = answeredIn(recording)
    const usable = answered.filter(({ review }) => review.supported)
    expect(usable.length / answered.length).toBeGreaterThan(0.8)
  },
)
