import { expect, test } from 'bun:test'
import { joinedSets } from './joined-sets'

test('sets with an item in common become one, whatever the order they are joined in', () => {
  const sets = joinedSets<string>()
  sets.join(['alone'])
  sets.join(['a', 'b'])
  sets.join(['c', 'd'])
  expect(sets.isJoined('a', 'd')).toBe(false)
  sets.join(['b', 'c'])
  expect(sets.isJoined('a', 'd')).toBe(true)
  expect(sets.all().map((set) => set.toSorted())).toEqual([['alone'], ['a', 'b', 'c', 'd']])
})

test('a chain of a hundred thousand items is followed in well under a second', () => {
  const sets = joinedSets<number>()
  const started = performance.now()
  for (let i = 0; i < 100_000; i++) sets.join([i + 1, i])
  expect(sets.all()).toHaveLength(1)
  expect(performance.now() - started).toBeLessThan(1000)
})
