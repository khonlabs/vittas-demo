import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each(['bun', 'node'] as const)('an upload whose caller leaves, on %s', (runtime) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/unfinished-app.ts`, { runtime })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  async function leave(path: string) {
    const socket = connect(Number(new URL(app.url).port), 'localhost')
    socket.on('error', () => {})
    socket.write(`POST ${path} HTTP/1.1\r\nhost: localhost\r\ncontent-length: 1000\r\n\r\n{"a":`)
    setTimeout(() => socket.resetAndDestroy(), 100)
    // The function often hears of it after the request is over
    const spans = await app.collector.waitFor((all) => {
      const request = all.find((span) => span.kind === 'server' && span.attributes['url.path'] === path)
      const trace = all.filter((span) => span.traceId === request?.traceId)
      return trace.some(({ layer }) => layer === 'handler') ? trace : undefined
    })
    return {
      status: spans.find((span) => span.kind === 'server')!.attributes['http.response.status_code'],
      errors: spans.flatMap((span) => span.exceptions.map((exception) => exception['exception.message'])),
      failed: spans.some((span) => span.failed),
    }
  }

  test.concurrent.each(['/json', '/file'])('has no status in POST %s, and did not fail', async (path) => {
    expect(await leave(path)).toEqual({ status: undefined, errors: [], failed: false })
  })

  test.concurrent('fails when the app itself has an error', async () => {
    expect(await leave('/failed-file')).toMatchObject({ errors: ['The disk is full'], failed: true })
  })
})
