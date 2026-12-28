import { expect, test } from 'bun:test'
import { RangeSchema } from './common'

const isRange = (value: unknown) => RangeSchema.safeParse(value).success

test('a range is a known quick range, or a start and an end that make sense', () => {
  const day = 24 * 3_600_000
  expect(['5m', '24h', '30d', `0-${day}`].map(isRange)).toEqual([true, true, true, true])
  const farAway = 9e15
  const wrong = ['3d', '', `${day}-0`, '0-59999', `0-${367 * day}`, `-1-${day}`, `0.5-${day}`, `0-${day}-1`]
  expect([...wrong, `${farAway}-${farAway + day}`].filter(isRange)).toEqual([])
})
