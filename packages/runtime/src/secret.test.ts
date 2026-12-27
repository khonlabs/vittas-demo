import { expect, test } from 'bun:test'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSealer, ensureSecret, readSecret } from './secret'

test('the secret is generated once, and only the file owner can read it', async () => {
  const env = { SECRET_FILE: join(await mkdtemp(join(tmpdir(), 'vittas-')), 'data/secret') }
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
