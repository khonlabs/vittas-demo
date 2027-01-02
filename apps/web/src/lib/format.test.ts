import { expect, test } from 'bun:test'
import { firstLetter, rate, times } from './format'

test('the first letter of a name can be a whole emoji or flag', () => {
  expect(firstLetter('shop')).toBe('s')
  expect(firstLetter('👩‍💻 Dev team')).toBe('👩‍💻')
  expect(firstLetter('🇹🇭 Shop')).toBe('🇹🇭')
})

test('a few requests a day are not told as a tiny number per minute', () => {
  const day = 24 * 60
  expect(rate(12_919, day)).toBe('9 per minute')
  expect(rate(600, day)).toBe('25 per hour')
  expect(rate(15, 23.5 * 60)).toBe('15 per day')
  expect(rate(0, day)).toBe('0 per minute')
})

test('a large ratio has no decimals, like any other large number', () => {
  expect([1.84, 9.96, 11.02, 1_234].map(times)).toEqual(['1.8×', '10×', '11×', '1,234×'])
})
