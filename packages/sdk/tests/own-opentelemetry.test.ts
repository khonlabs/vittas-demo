import { expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

const CASES = (['bun', 'node'] as const).flatMap((runtime) => [
  { runtime, order: 'before', env: undefined },
  { runtime, order: 'after', env: { SDK_FIRST: '1' } },
])

test.concurrent.each(CASES)(
  'an app on $runtime whose OpenTelemetry starts $order the SDK keeps every span and header of its own, once',
  async ({ runtime, env }) => {
    await using app = await launchTracedApp(`${import.meta.dir}/own-opentelemetry-app.ts`, { runtime, env })
    const { body, outline } = await app.request('/')
    const { sent, spans } = JSON.parse(body) as { sent: string[]; spans: { name: string; parent: string }[] }
    expect(spans.map((span) => span.name)).toEqual(['GET', 'pg.connect', 'connect', 'get'])
    expect(sent).toEqual([spans[0]!.parent])
    expect(outline).toEqual(['request GET /', expect.stringMatching(/^ {2}external GET /), '  db pg.connect'])
  },
)
