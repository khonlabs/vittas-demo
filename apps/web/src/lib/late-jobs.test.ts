import { expect, test } from 'bun:test'
import { findNothingNew } from './late-jobs'

const late = [{ job: 'check-uptime' as const, since: null, error: null }]

test('a job finds nothing new while it is late', () => {
  expect(findNothingNew({ late, isDiskFull: false }, ['check-uptime'])).toBe(true)
  expect(findNothingNew({ late, isDiskFull: false }, ['group-errors', 'detect-issues'])).toBe(false)
  expect(findNothingNew({ late: [], isDiskFull: false }, ['group-errors'])).toBe(false)
})

test('on a full disk no job finds anything new, except the one that calls the addresses itself', () => {
  const full = { late: [], isDiskFull: true }
  expect(findNothingNew(full, ['group-errors', 'detect-issues'])).toBe(true)
  expect(findNothingNew(full, ['evaluate-alerts'])).toBe(true)
  expect(findNothingNew(full, ['check-uptime'])).toBe(false)
})
