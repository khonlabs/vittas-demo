import { expect, test } from 'bun:test'
import { readEnv } from './env'

test('an empty value uses the default, and an invalid one names the variable', () => {
  expect(readEnv({ CLICKHOUSE_DB: '' }).CLICKHOUSE_DB).toBe('vittas')
  expect(() => readEnv({ PUBLIC_URL: 'x' })).toThrow('PUBLIC_URL')
})
