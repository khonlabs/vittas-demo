import { expect, test } from 'bun:test'
import { firstLetter } from './format'

test('the first letter of a name can be a whole emoji or flag', () => {
  expect(firstLetter('shop')).toBe('s')
  expect(firstLetter('👩‍💻 Dev team')).toBe('👩‍💻')
  expect(firstLetter('🇹🇭 Shop')).toBe('🇹🇭')
})
