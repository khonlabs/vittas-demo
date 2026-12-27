import { expect, test } from 'bun:test'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixedRetention, readEnv } from './env'
import { createSealer, ensureSecret, readSecret } from './secret'

test('an empty value uses the default, and an invalid one names the variable', () => {
  expect(readEnv({ CLICKHOUSE_DB: '' }).CLICKHOUSE_DB).toBe('vitthas')
  expect(() => readEnv({ RETENTION_DAYS: 'x' })).toThrow('RETENTION_DAYS')
})

test('only the retention that is set in the environment is fixed', () => {
  expect(fixedRetention(readEnv({ RETENTION_DAYS: '', MAX_STORAGE_GB: '' }))).toEqual({})
  expect(fixedRetention(readEnv({ RETENTION_DAYS: '14', MAX_STORAGE_GB: '20' }))).toEqual({
    detailDays: 14,
    maxBytes: 20_000_000_000,
  })
})

test('the secret is generated once, and only the file owner can read it', async () => {
  const env = { SECRET_FILE: join(await mkdtemp(join(tmpdir(), 'vitthas-')), 'data/secret') }
  await expect(readSecret(env)).rejects.toThrow('migrate')
  await Promise.all([ensureSecret(env), ensureSecret(env)])
  const first = await readSecret(env)
  await ensureSecret(env)
  expect(await readSecret(env)).toBe(first)
  expect(first).toHaveLength(43)
  expect((await stat(env.SECRET_FILE)).mode & 0o777).toBe(0o600)
})

test('an encrypted value opens only with the same secret', async () => {
  const sealer = await createSealer('a'.repeat(32))
  const sealed = await sealer.seal('sk-ant-clé')
  expect(sealed).not.toContain('sk-ant')
  expect(await sealer.open(sealed)).toBe('sk-ant-clé')
  await expect((await createSealer('b'.repeat(32))).open(sealed)).rejects.toThrow()
})
