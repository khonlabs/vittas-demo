import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each([
  ['bun', 'express'],
  ['node', 'express'],
  ['bun', 'express-4'],
  ['node', 'express-4'],
] as const)('a request without a whole answer, on %s with %s', (runtime, library) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/unfinished-app.ts`, {
      runtime,
      env: { EXPRESS: library },
    })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  /** The caller leaves after a part of the answer. One who sent only a part of the body gets none, and leaves after a while. */
  async function leave(method: string, path: string) {
    const { promise: isOver, resolve } = Promise.withResolvers<void>()
    const socket = connect(Number(new URL(app.url).port), 'localhost')
    const length = method === 'POST' ? 'content-length: 1000\r\n' : ''
    socket.write(`${method} ${path} HTTP/1.1\r\nhost: localhost\r\n${length}\r\n${length && 'a part'}`)
    const timer = method === 'POST' ? setTimeout(() => socket.destroy(), 200) : undefined
    // An answer that is still on its way makes this an error for the app, and not only an end
    socket.once('data', () => socket.resetAndDestroy())
    socket.on('close', () => resolve()).on('error', () => {})
    await isOver
    clearTimeout(timer)
    return traceOf(path)
  }

  async function traceOf(path: string) {
    const spans = await app.collector.waitFor((all) => {
      const request = all.find((span) => span.kind === 'server' && span.attributes['url.path'] === path)
      return request && all.filter((span) => span.traceId === request.traceId)
    })
    const request = spans.find((span) => span.kind === 'server')!
    return {
      status: request.attributes['http.response.status_code'],
      failed: request.failed,
      errors: spans.flatMap((span) => span.exceptions.map((exception) => exception['exception.message'])),
    }
  }

  test.concurrent.each([
    ['GET', '/download', '200'],
    ['GET', '/export', '200'],
    ['POST', '/upload', undefined],
    ['POST', '/json', undefined],
  ])('a caller who leaves during %s %s is no failure of the app', async (method, path, status) => {
    expect(await leave(method, path)).toEqual({ status, failed: false, errors: [] })
  })

  test.concurrent('an error of the app counts, also when the caller has left', async () => {
    const found = await leave('POST', '/failed-upload')
    expect(found).toEqual({ status: '500', failed: true, errors: ['The disk is full'] })
  })

  test.concurrent.each([
    ['/broken', 'The report broke'],
    ['/given-up', 'The report was given up'],
  ])(
    'an answer that broke off because of an error is a failure with the status that was sent: %s',
    async (path, message) => {
      await fetch(app.url + path)
        .then((response) => response.text())
        .catch(() => {})
      expect(await traceOf(path)).toEqual({ status: '200', failed: true, errors: [message] })
    },
  )
})
