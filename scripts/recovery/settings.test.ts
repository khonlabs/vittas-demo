import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { createInstallation, type Installation } from './installation'

/** One wrong value for each setting that Compose itself can't check */
const WRONG = {
  PUBLIC_URL: 'vittas.example.com',
  PUBLIC_INGEST_URL: 'ingest.example.com',
  ALLOW_SIGN_UP: 'maybe',
  TZ: 'Bangkok',
  INGEST_MEMORY_MB: 'lots',
  VITTAS_SECRET: 'short',
}

let installation: Installation
beforeAll(async () => {
  installation = await createInstallation({ name: 'vittas-settings', webPort: 3398, ingestPort: 3399 })
})
afterAll(() => installation.remove(), 60_000)

test('nothing starts with a wrong setting, and the log of migrate names every one of them', async () => {
  const lines = Object.entries(WRONG).map((setting) => setting.join('='))
  await Bun.write(join(installation.folder, '.env'), lines.join('\n'))
  const started = await installation.compose('up', '--detach').nothrow()
  expect(started.exitCode).not.toBe(0)
  const log = await installation.compose('logs', 'migrate').text()
  for (const name of Object.keys(WRONG)) expect(log).toContain(name)

  // The way out that the README names
  await Bun.write(join(installation.folder, '.env'), 'TZ=Asia/Bangkok')
  await installation.compose('up', '--detach', '--wait', 'web', 'ingest', 'worker')
})

test('no container can fill the disk with its log', async () => {
  const config: { services: Record<string, { logging?: { options?: object } }> } = await installation
    .compose('config', '--format', 'json')
    .json()
  for (const [name, { logging }] of Object.entries(config.services))
    expect([name, logging?.options]).toEqual([name, { 'max-size': '10m', 'max-file': '3' }])
})
