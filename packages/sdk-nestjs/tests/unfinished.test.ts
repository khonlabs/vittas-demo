import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each([
  ['bun', 'Express'],
  ['node', 'Express'],
  ['bun', 'Fastify'],
  ['node', 'Fastify'],
] as const)('a request without a whole answer, on %s with %s', (runtime, platform) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/unfinished-app.ts`, {
      runtime,
      env: { FASTIFY: platform === 'Fastify' ? '1' : '' },
    })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  /** Sends a request with a part of its body. The caller leaves after a part of the answer, or when there is none for a while. */
  async function leave(method: string, path: string) {
    const { promise: isOver, resolve } = Promise.withResolvers<void>()
    const socket = connect(Number(new URL(app.url).port), 'localhost')
    const body = method === 'POST' ? 'content-type: app/file\r\ncontent-length: 1000\r\n' : ''
    socket.write(`${method} ${path} HTTP/1.1\r\nhost: localhost\r\n${body}\r\n${body && 'a part'}`)
    const timer = setTimeout(() => socket.destroy(), 200)
    socket.once('data', () => socket.resetAndDestroy())
    socket.on('close', () => resolve()).on('error', () => {})
    await isOver
    clearTimeout(timer)
    return traceOf(path)
  }

  async function traceOf(path: string) {
    const spans = await app.collector.waitFor((all) => {
      const request = all.find((span) => span.kind === 'server' && span.attributes['url.path'] === path)
      const trace = all.filter((span) => span.traceId === request?.traceId)
      return trace.some(({ layer }) => layer === 'handler') ? trace : undefined
    })
    return {
      failed: spans.filter((span) => span.failed).map((span) => span.name),
      errors: spans.flatMap((span) => span.exceptions.map((exception) => exception['exception.message'])),
    }
  }

  test.concurrent.each([
    ['GET', '/download'],
    ['POST', '/upload'],
    ['POST', '/late-upload'],
  ])('a caller who leaves during %s %s is no failure, in the request or its steps', async (method, path) => {
    expect(await leave(method, path)).toEqual({ failed: [], errors: [] })
  })

  test.concurrent.each([
    ['/failed-upload', 'FilesController.failedUpload'],
    ['/late-failed-upload', 'FilesController.lateFailedUpload'],
  ])('an error of the app in POST %s counts, also when the caller has left', async (path, handler) => {
    const { failed, errors } = await leave('POST', path)
    expect(failed).toContain(handler)
    expect(errors).toEqual(['The disk is full'])
  })

  test.concurrent('an error that the app closes the connection with is one of the app', async () => {
    await fetch(`${app.url}/given-up`)
      .then((response) => response.text())
      .catch(() => {})
    const { failed, errors } = await traceOf('/given-up')
    expect(failed).toContain('FilesController.givenUp')
    expect(errors).toEqual(['The export broke'])
  })

  test.concurrent('a file that breaks in the middle fails its request, which has status 200', async () => {
    await fetch(`${app.url}/broken`)
      .then((response) => response.text())
      .catch(() => {})
    expect(await traceOf('/broken')).toEqual({ failed: ['GET /broken'], errors: ['The report broke'] })
  })
})
