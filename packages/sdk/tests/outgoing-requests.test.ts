import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type CollectedSpan, launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each(['bun', 'node'] as const)('requests to other services, on %s', (runtime) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/outgoing-app.ts`, { runtime })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  describe.each(['fetch', 'node:http'])('with %s', (client) => {
    const send = async (name: string, init?: RequestInit) => {
      const path = `/${encodeURIComponent(client)}/${encodeURIComponent(name)}`
      const { body, spans } = await app.request(path, init)
      const answer: unknown = JSON.parse(body)
      const received = typeof answer === 'string' && answer.startsWith('[') ? JSON.parse(answer) : answer
      return { received, spans, step: spans.find((span) => span.layer === 'external')! }
    }
    const parentOf = ({ traceId, id }: CollectedSpan) => `00-${traceId}-${id}-01`

    test.concurrent.each(['sends no header', 'passes on what it got', 'writes it by itself'])(
      'the other service continues the trace once, when the app %s',
      async (name) => {
        const { received, step } = await send(name)
        expect(received).toEqual([parentOf(step)])
      },
    )

    test.concurrent('a request that one server of the app hands to another one counts once', async () => {
      const { spans } = await send('sends no header')
      const received = spans.filter((span) => span.layer === 'request').map((span) => span.name)
      // The other service is in the same app
      expect(received.toSorted()).toEqual(['GET', 'GET /:client/:case'])
    })

    test.concurrent.each([
      ['00', 'sends no header'],
      ['00', 'passes on what it got'],
      ['01', 'passes on what it got'],
    ])('a caller with the flag %s is told on when the app %s, and no step is missing', async (flag, name) => {
      const traceId = crypto.randomUUID().replaceAll('-', '')
      const caller = '00f067aa0ba902b7'
      const headers = { traceparent: `00-${traceId}-${caller}-${flag}` }
      const { received, spans, step } = await send(name, { headers })
      expect(received).toEqual([`00-${traceId}-${step.id}-${flag}`])
      // Both servers are ones with the SDK
      const [entry, other] = ['GET /:client/:case', 'GET'].map((is) => spans.find((span) => span.name === is))
      expect([entry?.parentId, step.parentId, other?.parentId]).toEqual([caller, entry?.id, step.id])
    })

    test.concurrent(
      'the OpenTelemetry of the app keeps its place in a trace that both continue',
      async () => {
        const { received, step } = await send('traces by itself')
        expect(received).toEqual([`00-${step.traceId}-${'2'.repeat(16)}-01`])
      },
    )

    test.concurrent('what Sentry sends about the app is no work of the app', async () => {
      const { received, step } = await send('reports to Sentry')
      expect(received).toEqual([])
      expect(step).toBeUndefined()
    })

    test.concurrent('an app that asks for another trace gets that one', async () => {
      const { received } = await send('asks for another trace')
      expect(received).toEqual([`00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`])
    })

    test.concurrent('the address says where it went, without ids, passwords and tokens', async () => {
      const { step } = await send('sends no header')
      expect(step.name).toMatch(/^GET 127\.0\.0\.1:\d+\/orders\/:id$/)
      expect(step.attributes['url.full']).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/orders\/:id$/)
      expect(JSON.stringify([step.name, step.attributes])).not.toContain('secret')
    })

    test.concurrent(
      'an answer that says something broke is a failure, and one that the app stops is none',
      async () => {
        const [broken, late, stopped] = await Promise.all(
          ['broken', 'gives up', 'is told to stop'].map((name) => send(name)),
        )
        expect(broken!.step.attributes['http.response.status_code']).toBe('503')
        expect(late!.received).toBeOneOf(['TimeoutError', 'AbortError'])
        expect(stopped!.received).toBe('AbortError')
        expect([broken, late, stopped].map((sent) => sent!.step.failed)).toEqual([true, true, false])
      },
    )

    // Closes all connections of the other service, so nothing else can run at the same time
    test('an answer that the app does not read is over when it came, and is no failure', async () => {
      const { received, step } = await send('does not read')
      expect(received).toBe(200)
      expect(step.attributes['http.response.status_code']).toBe('200')
      expect(step.failed).toBe(false)
      expect(step.durationMs).toBeLessThan(200)
    })
  })
})

describe.each(['bun', 'node'] as const)('an app on %s whose own OpenTelemetry', (runtime) => {
  test.concurrent.each([
    ['0', '01', '00'],
    ['1', '00', '01'],
  ])('keeps %s of all traces decides what others are told, not its caller', async (ratio, came, sent) => {
    await using app = await launchTracedApp(`${import.meta.dir}/outgoing-app.ts`, {
      runtime,
      env: { OWN_RATIO: ratio },
    })
    for (const client of ['fetch', 'node:http']) {
      const headers = {
        traceparent: `00-${crypto.randomUUID().replaceAll('-', '')}-00f067aa0ba902b7-${came}`,
      }
      const { body, spans } = await app.request(`/${client}/${encodeURIComponent('sends no header')}`, {
        headers,
      })
      const step = spans.find(({ layer }) => layer === 'external')!
      expect(JSON.parse(JSON.parse(body))).toEqual([`00-${step.traceId}-${step.id}-${sent}`])
      expect(spans.filter(({ kind }) => kind === 'server')).toHaveLength(2)
    }
  })
})
