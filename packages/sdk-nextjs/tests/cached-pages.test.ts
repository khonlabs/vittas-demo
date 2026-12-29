import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TracedApp } from '@vittas/testing/traced-app'
import { launchNextApp } from './next-app'

describe.each(['node', 'bun'] as const)('an app on %s that makes pages in advance', (runtime) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchNextApp({ name: 'cached-app', runtime })
  }, 60_000)
  afterAll(() => app[Symbol.asyncDispose]())

  test('answers although the steps, logs and metrics of the page need the time', async () => {
    // Not one that another server has made already, because they share what they keep
    const { status, outline } = await app.request(`/on-${runtime}`)
    expect(status).toBe(200)
    expect(outline).toEqual(
      expect.arrayContaining(['    provider orders.price', '    provider orders.check']),
    )
    await app.collector.waitFor(() =>
      app.collector.logs.filter(({ message }) => message === `order on-${runtime}`),
    )
    expect(app.logs).not.toContain('unstable value')
  })
})
