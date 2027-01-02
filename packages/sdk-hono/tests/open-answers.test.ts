import { expect, test } from 'bun:test'
import { testOpenAnswers } from '@vittas/testing/open-answers'
import { BROKEN, FIRST_PART_MS, LATER_WORK, REST_MS } from '@vittas/testing/open-answers-app'
import { launchTracedApp } from '@vittas/testing/traced-app'

const launch = (runtime: 'bun' | 'node') =>
  launchTracedApp(`${import.meta.dir}/open-answers-app.ts`, { runtime })

testOpenAnswers({ launch })

test.each(['bun', 'node'] as const)(
  'a stream that compress() changes lasts until its last part, and fails its request when it breaks, on %s',
  async (runtime) => {
    await using app = await launch(runtime)
    const ask = async (path: string) => {
      const traceId = crypto.randomUUID().replaceAll('-', '')
      const headers = { traceparent: `00-${traceId}-00f067aa0ba902b7-01`, 'accept-encoding': 'gzip' }
      const response = await fetch(app.url + path, { headers })
      expect(response.headers.get('content-encoding')).toBe('gzip')
      await response.text().catch(() => '')
      const [request] = await app.collector.waitFor((spans) =>
        spans.filter((span) => span.traceId === traceId && span.kind === 'server'),
      )
      return request!
    }
    const whole = await ask('/zipped/export')
    expect(whole.failed).toBe(false)
    expect(whole.durationMs).toBeGreaterThan(FIRST_PART_MS + REST_MS - 50)
    const [log] = await app.collector.waitFor(() =>
      app.collector.logs.filter(({ message }) => message === LATER_WORK),
    )
    expect(log!.traceId).toBe(whole.traceId)
    expect(await ask('/zipped/broken')).toMatchObject({ failed: true, statusMessage: BROKEN })
  },
)
