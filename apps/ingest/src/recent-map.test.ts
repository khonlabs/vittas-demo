import { expect, test } from 'bun:test'
import { RecentMap } from './recent-map'

const keysOf = <Value>(map: RecentMap<Value>, ...keys: string[]) =>
  keys.filter((key) => map.get(key) !== undefined)

test('the oldest entries are forgotten first, and one that was set again is not old', () => {
  const map = new RecentMap<number>(2)
  map.set('a', 1)
  map.set('b', 2)
  map.set('a', 3)
  map.set('c', 4)
  expect(keysOf(map, 'a', 'b', 'c')).toEqual(['a', 'c'])
})

test('a large entry takes the place of many small ones, and gives it back when it is replaced', () => {
  const map = new RecentMap<string>(10, (text) => text.length)
  for (const key of ['a', 'b', 'c', 'd']) map.set(key, 'xx')
  map.set('e', 'x'.repeat(8))
  expect(keysOf(map, 'a', 'b', 'c', 'd', 'e')).toEqual(['d', 'e'])
  map.set('e', 'xx')
  for (const key of ['f', 'g', 'h']) map.set(key, 'xx')
  expect(keysOf(map, 'd', 'e', 'f', 'g', 'h')).toEqual(['d', 'e', 'f', 'g', 'h'])
})
