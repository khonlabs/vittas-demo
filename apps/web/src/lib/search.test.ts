import { expect, test } from 'bun:test'
import { LogsSearchSchema, ScopeSearchSchema, TrafficSearchSchema } from './search'

test('a link opens without the values that the API would refuse, and keeps the rest', () => {
  const tooLong = 'Cannot read properties of undefined '.repeat(6)
  expect(TrafficSearchSchema.parse({ q: tooLong, status: 'error', code: 'x', page: 0, sort: 'p99' })).toEqual(
    {
      status: 'error',
      sort: 'p99',
    },
  )
  expect(LogsSearchSchema.parse({ q: tooLong, level: 'loud', page: 2 })).toEqual({ page: 2 })
  expect(ScopeSearchSchema.parse({ project: 'shop', range: '9 lives' })).toEqual({ project: 'shop' })
})

test('what a link leaves out stays out, also when the API has a default for it', () => {
  expect(TrafficSearchSchema.parse({})).toEqual({})
  expect(LogsSearchSchema.parse({})).toEqual({})
})
