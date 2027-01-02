import { expect, test } from 'bun:test'
import { type Database, hashToken } from '@vittas/postgres'
import { createLogger } from '@vittas/runtime'
import { createKeyResolver } from './api-keys'

const MINUTE = 60_000

/** PostgreSQL with one valid key */
function setup() {
  const state = { valid: hashToken('good'), isDown: false, lookups: 0 }
  const findFirst = async ({ where }: { where: { keyHash: string } }) => {
    state.lookups++
    if (state.isDown) throw new Error('Cannot connect')
    return where.keyHash === state.valid ? { id: 'key', projectId: 'p', samplingPolicy: {} } : undefined
  }
  const update = () => ({ set: () => ({ where: async () => {} }) })
  const db = { query: { apiKey: { findFirst } }, update } as unknown as Database
  const keys = createKeyResolver(db, { ...createLogger('test'), warn: () => {} })
  const projectOf = async (key: string, now: number) => (await keys.resolve(key, now))?.projectId
  return { state, projectOf }
}

test('a key that worked keeps working while the database is down, also after someone sent any number of wrong ones', async () => {
  const { state, projectOf } = setup()
  expect(await projectOf('good', 0)).toBe('p')
  for (let i = 0; i < 10_001; i++) await projectOf(`wrong ${i}`, 0)
  state.isDown = true
  expect(await projectOf('good', MINUTE)).toBe('p')
  expect(await projectOf('good', 10 * MINUTE)).toBe('p')
})

test('a revoked key stops working within 30 seconds, and stays wrong', async () => {
  const { state, projectOf } = setup()
  expect(await projectOf('good', 0)).toBe('p')
  state.valid = ''
  expect(await projectOf('good', 31_000)).toBeUndefined()
  state.isDown = true
  expect(await projectOf('good', 32_000)).toBeUndefined()
})

test('a key is looked up once, however many requests come with it, and one that could not be checked is not taken for wrong', async () => {
  const { state, projectOf } = setup()
  state.isDown = true
  await expect(projectOf('good', 0)).rejects.toThrow('Cannot connect')
  state.isDown = false
  const requests = ['good', 'good', 'wrong', 'wrong']
  expect(await Promise.all(requests.map((key) => projectOf(key, 0)))).toEqual([
    'p',
    'p',
    undefined,
    undefined,
  ])
  await projectOf('good', 1_000)
  await projectOf('wrong', 1_000)
  expect(state.lookups).toBe(3)
})
