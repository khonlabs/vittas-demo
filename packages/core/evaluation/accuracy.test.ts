import { expect, test } from 'bun:test'
import { GROUPING_METHOD, shortHash } from '../src/fingerprint'
import { CORPORA, type Runtime } from './corpora'
import { scoreGrouping } from './score'
import { vittas } from './strategies'

/** Slightly below the measured results, so a change that makes grouping worse in any language shows up at once */
const MINIMUM: Record<Runtime, { precision: number; recall: number }> = {
  'Node.js': { precision: 0.99, recall: 0.9 },
  Bun: { precision: 0.99, recall: 0.9 },
  Go: { precision: 0.94, recall: 0.82 },
  Python: { precision: 0.99, recall: 0.93 },
  Java: { precision: 0.99, recall: 0.9 },
  PHP: { precision: 0.99, recall: 0.94 },
  '.NET': { precision: 0.94, recall: 0.84 },
}

test.each(Object.entries(MINIMUM))(
  'groups real errors from %s correctly and hardly ever merges different issues',
  (runtime, minimum) => {
    const { precision, recall } = scoreGrouping(CORPORA[runtime as Runtime], vittas)
    expect(precision).toBeGreaterThan(minimum.precision)
    expect(recall).toBeGreaterThan(minimum.recall)
  },
)

test('a change that gives errors another fingerprint has the next number, or every known error would open again', () => {
  const fingerprints = Object.values(CORPORA).flatMap((corpus) => corpus.map(vittas))
  // New samples change the second value only
  expect([GROUPING_METHOD, shortHash(fingerprints)]).toEqual([1, '87295074d6ef1fb9'])
})

test('the score shows both wrong merges and wrong splits', () => {
  const occurrence = (defect: string, message: string) => ({
    app: 'a',
    version: '1',
    route: '',
    type: 'Error',
    stacktrace: '',
    defect,
    message,
  })
  const mixed = [occurrence('x', '1'), occurrence('x', '1'), occurrence('y', '1')]
  expect(scoreGrouping(mixed, (o) => o.message)).toMatchObject({ precision: 1 / 3, recall: 1, groups: 1 })
  const split = [occurrence('x', '1'), occurrence('x', '1'), occurrence('x', '2')]
  expect(scoreGrouping(split, (o) => o.message)).toMatchObject({ precision: 1, recall: 1 / 3, groups: 2 })
})
