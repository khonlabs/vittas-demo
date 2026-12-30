import { expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

test.concurrent.each(['bun', 'node'] as const)(
  'an app that measures itself with @fastify/otel gets no span for the hooks of the SDK, on %s',
  async (runtime) => {
    await using app = await launchTracedApp(`${import.meta.dir}/own-opentelemetry-app.ts`, { runtime })
    const { outline } = await app.request('/')
    const own = (await (await fetch(`${app.url}/finished`)).json()) as (string | null)[]
    // The request itself has no such name
    expect(own.slice(0, 4)).toEqual(['checkSession', 'loadCustomer', 'showOrders', null])
    expect(outline).toContain('  guard checkSession')
    expect(outline).toContain('  middleware loadCustomer')
  },
)
