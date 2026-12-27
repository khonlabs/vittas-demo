import { expect, test } from 'bun:test'
import { bytes, clockIn, duration } from './format'

const AT = Date.UTC(2026, 11, 31, 17, 5, 9)

test('a time is written for the time zone of the reader, also across midnight', () => {
  expect(clockIn('UTC').dateTime(AT)).toBe('31 Dec 17:05')
  expect(clockIn('Asia/Bangkok').dateTime(AT)).toBe('1 Jan 00:05')
  expect(clockIn('Asia/Kolkata').timeSec(AT)).toBe('22:35:09')
  expect(clockIn('America/New_York').day(AT)).toBe('31 Dec')
  expect(clockIn('Asia/Bangkok').date(AT)).toBe('1 Jan 2027')
})

test('daylight saving time follows the date', () => {
  const berlin = clockIn('Europe/Berlin')
  expect(berlin.time(Date.UTC(2026, 6, 1, 12))).toBe('14:00')
  expect(berlin.time(Date.UTC(2026, 11, 1, 12))).toBe('13:00')
})

test('a size has up to three digits and moves to the next unit at 1,000', () => {
  expect([0, 999, 1000, 45_678, 123_456_789, 1_240_000_000, 5e15].map(bytes)).toEqual([
    '0 B',
    '999 B',
    '1 KB',
    '45.7 KB',
    '123 MB',
    '1.24 GB',
    '5 PB',
  ])
})

test('a period says its date once when it ends on the same day, and seconds only when it is short', () => {
  const { span } = clockIn('UTC')
  const at = (day: number, hour: number, minute = 0, second = 0) =>
    Date.UTC(2026, 11, day, hour, minute, second)
  expect(span(at(26, 14), at(26, 14, 10))).toBe('26 Dec 14:00–14:10')
  expect(span(at(26, 14, 0, 20), at(26, 14, 5, 7))).toBe('26 Dec 14:00:20–14:05:07')
  expect(span(at(26, 14), at(27, 2))).toBe('26 Dec 14:00 to 27 Dec 02:00')
})

test('round times follow the clock of the reader, also on the day it is moved', () => {
  const HOUR = 3_600_000
  const labels = (timeZone: string, from: number, hours: number, step: number) => {
    const clock = clockIn(timeZone)
    return clock.roundTimes(from, from + hours * HOUR, step).map(clock.dateTime)
  }
  expect(labels('Asia/Kolkata', Date.UTC(2026, 11, 26, 14, 7), 3, HOUR)).toEqual([
    '26 Dec 20:00',
    '26 Dec 21:00',
    '26 Dec 22:00',
  ])
  // Clocks in Berlin go back from 3:00 to 2:00 on 25 October, and forward from 2:00 to 3:00 on 29 March
  expect(labels('Europe/Berlin', Date.UTC(2026, 9, 24, 23), 60, 24 * HOUR)).toEqual([
    '26 Oct 00:00',
    '27 Oct 00:00',
  ])
  expect(labels('Europe/Berlin', Date.UTC(2026, 2, 28, 20), 19, 6 * HOUR)).toEqual([
    '29 Mar 00:00',
    '29 Mar 06:00',
    '29 Mar 12:00',
  ])
})

test('how long something lasted is in its two largest units, and never nothing', () => {
  const minutes = [0, 23, 60, 83, 24 * 60, 51 * 60 + 5]
  expect(minutes.map((m) => duration(m * 60_000))).toEqual([
    '1 min',
    '23 min',
    '1 h',
    '1 h 23 min',
    '1 d',
    '2 d 3 h',
  ])
})
