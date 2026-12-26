import { expect, test } from 'bun:test'
import { dayName, daysIn, monthName, monthOf, monthsBetween } from './month'

test('a month starts at midnight in UTC, wherever the machine is', () => {
  expect(monthOf(Date.UTC(2026, 11, 31, 23, 59))).toBe('2026-12')
  expect(monthOf(Date.UTC(2027, 0, 1))).toBe('2027-01')
  expect([monthName('2026-12'), dayName('2026-12-01')]).toEqual(['December 2026', '1 Dec'])
})

test('a month has all of its days, also in a leap year', () => {
  expect(daysIn('2028-02')).toHaveLength(29)
  expect([daysIn('2026-12')[0], daysIn('2026-12').at(-1)]).toEqual(['2026-12-01', '2026-12-31'])
})

test('months are listed across a new year', () => {
  expect(monthsBetween('2026-11', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01'])
  expect(monthsBetween('2026-12', '2026-12')).toEqual(['2026-12'])
})
