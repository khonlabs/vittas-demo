import { expect, test } from 'bun:test'
import { readEnv } from './env'

test('an empty value uses the default, and an invalid one names the variable', () => {
  expect(readEnv({ CLICKHOUSE_DB: '' }).CLICKHOUSE_DB).toBe('vittas')
  expect(() => readEnv({ PUBLIC_URL: 'x' })).toThrow('PUBLIC_URL')
  expect(() => readEnv({ PUBLIC_URL: 'example.com:4319' })).toThrow('PUBLIC_URL')
})

test('a public address works however people copy it', () => {
  const env = readEnv({
    PUBLIC_URL: 'https://Vittas.example.com/sign-in',
    PUBLIC_INGEST_URL: 'https://example.com/ingest/',
  })
  // Paths are added to the end of both
  expect(env.PUBLIC_URL).toBe('https://vittas.example.com')
  expect(env.PUBLIC_INGEST_URL).toBe('https://example.com/ingest')
})

test('a time zone has to be one, because any other value would quietly mean UTC', () => {
  expect(readEnv({ TZ: 'Asia/Bangkok' }).TZ).toBe('Asia/Bangkok')
  for (const TZ of ['Bangkok', 'GMT+7', '+07:00']) expect(() => readEnv({ TZ })).toThrow('TZ')
})
