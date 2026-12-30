import { expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

test.concurrent.each(['bun', 'node'] as const)(
  'another library that measures the app finds the names of its functions, on %s',
  async (runtime) => {
    await using app = await launchTracedApp(`${import.meta.dir}/names-app.ts`, { runtime })
    const { body } = await app.request('/')
    expect(JSON.parse(body)).toEqual(['checkSession', 'showHome'])
  },
)
