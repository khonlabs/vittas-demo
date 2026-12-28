import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type CollectedSpan, launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each(['bun', 'node'] as const)('requests to other services, on %s', (runtime) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/outgoing-app.ts`, { runtime })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  describe.each(['fetch', 'node:http'])('with %s', (client) => {
    const send = async (name: string) => {
      const path = `/${encodeURIComponent(client)}/${encodeURIComponent(name)}`
      const { body, spans } = await app.request(path)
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
        const [broken, late, stopped] = await Promise.all(['broken', 'gives up', 'is told to stop'].map(send))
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
