import { expect, test } from 'bun:test'
import { statusLabel } from './request-status'

test('without a status, a request says that nobody got an answer and a job says how it ended', () => {
  const labelOf = (method: string, status: number | null, failed: boolean) =>
    statusLabel({ method, status, failed })
  expect(labelOf('GET', 404, false)).toBe('404')
  expect(labelOf('GET', null, false)).toBe('No answer')
  expect(labelOf('GET', null, true)).toBe('Failed')
  expect(labelOf('JOB', null, false)).toBe('OK')
  expect(labelOf('JOB', null, true)).toBe('Failed')
})
