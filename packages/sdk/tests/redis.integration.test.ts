import { describe, expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

/** Run `bun run infra` first */
describe.each(['bun', 'node'] as const)('ioredis on %s', (runtime) => {
  test.concurrent.each([
    ['lazy', 'the app'],
    ['pipelining', 'the app'],
    ['reconnecting', 'the app'],
    ['lazy', 'only a dependency'],
  ])(
    'a %s client that %s can find has every command in the request that asked for it',
    async (client, who) => {
      await using app = await launchTracedApp(`${import.meta.dir}/redis-app.ts`, {
        runtime,
        env: {
          REDIS_URL: 'redis://localhost:6379',
          ...(who === 'only a dependency' && { HIDDEN_DRIVER: '1' }),
        },
      })
      const answers = await Promise.all(
        Array.from({ length: 5 }, (_, key) => app.request(`/${client}/${key}`)),
      )
      for (const { outline } of answers)
        expect(outline).toEqual([
          'request GET /:client/:key',
          '  handler read',
          '    db GET',
          '    db GET',
          '    db TTL',
        ])
    },
  )
})
