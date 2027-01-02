import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { FW } from '@vittas/semantics'
import { BROKEN, FIRST_PART_MS, LATER_WORK } from './open-answers-app'
import type { TracedApp } from './traced-app'

/** When the callers leave the connections without an end */
const LEAVE_MS = 200

/** The app and its caller start their clocks at different moments, and the machine can be busy. It is less than the time between two parts. */
const TOLERANCE_MS = FIRST_PART_MS / 2

const sender = () => {
  const traceId = crypto.randomUUID().replaceAll('-', '')
  return { traceId, headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` } }
}

/** What the span of a request says */
async function requestOf({ collector }: TracedApp, traceId: string) {
  const [span] = await collector.waitFor((all) =>
    all.filter((each) => each.traceId === traceId && each.kind === 'server'),
  )
  const { attributes, durationMs, failed } = span!
  const answeredMs = attributes[FW.answeredMs]
  return {
    status: attributes['http.response.status_code'],
    answeredMs: answeredMs === undefined ? undefined : Number(answeredMs),
    durationMs,
    failed,
  }
}

/** Calls the app, and leaves after a while when the answer never ends. `caller` has when each thing arrived, in milliseconds. */
async function call(app: TracedApp, method: string, path: string, leaveMs?: number) {
  const { traceId, headers } = sender()
  const startedAt = performance.now()
  const passed = () => performance.now() - startedAt
  const caller = { headersMs: Infinity, firstPartMs: Infinity, endMs: Infinity }
  const signal = leaveMs === undefined ? null : AbortSignal.timeout(leaveMs)
  try {
    const { body } = await fetch(app.url + path, { method, headers, signal })
    caller.headersMs = passed()
    for await (const _ of body ?? []) caller.firstPartMs = Math.min(caller.firstPartMs, passed())
  } catch (error) {
    // It broke off
    if (!signal?.aborted && caller.headersMs === Infinity) throw error
  }
  caller.endMs = passed()
  return { traceId, caller, span: await requestOf(app, traceId) }
}

async function connect(app: TracedApp) {
  const { traceId, headers } = sender()
  const socket = new WebSocket(`${app.url.replace('http', 'ws')}/chat`, { headers })
  await new Promise((resolve) => socket.addEventListener('open', resolve))
  setTimeout(() => socket.close(), LEAVE_MS)
  return requestOf(app, traceId)
}

const expectNear = (ms: number | undefined, expected: number) =>
  expect(Math.abs(ms! - expected)).toBeLessThan(TOLERANCE_MS)

type Options = {
  /** How each runtime starts the sample app. It answers the addresses below with the functions in `open-answers-app.ts`. */
  launch: (runtime: 'bun' | 'node') => Promise<TracedApp>
  /** What comes before the addresses */
  prefix?: string
  /** Not every framework has WebSockets */
  hasSockets?: boolean
}

/** What every adapter has to say in the same way, whatever the framework and the runtime */
export function testOpenAnswers({ launch, prefix = '', hasSockets = true }: Options) {
  describe.each(['bun', 'node'] as const)('answers that stay open on %s', (runtime) => {
    let app: TracedApp
    beforeAll(async () => {
      app = await launch(runtime)
      // The first request loads code, which on a busy machine takes longer than the caller of a later one stays
      await call(app, 'GET', `${prefix}/order`)
    }, 120_000)
    afterAll(() => app[Symbol.asyncDispose]())

    test.concurrent('a subscription began when its headers went out, and lasts until its end', async () => {
      const { caller, span } = await call(app, 'GET', `${prefix}/events`)
      expect(span.status).toBe('200')
      expectNear(span.answeredMs, caller.headersMs)
      expectNear(span.durationMs, caller.endMs)
    })

    test.concurrent('the headers of a subscription are its answer to HEAD', async () => {
      const { caller, span } = await call(app, 'HEAD', `${prefix}/events`)
      expectNear(span.answeredMs, caller.headersMs)
      expect(span.durationMs).toBeGreaterThanOrEqual(span.answeredMs!)
    })

    test.concurrent.each(['/tools', '/words'])(
      'POST %s began with its first part, although its headers can go out before',
      async (path) => {
        const { caller, span } = await call(app, 'POST', prefix + path)
        expectNear(span.answeredMs, caller.firstPartMs)
        expectNear(span.durationMs, caller.endMs)
      },
    )

    test.concurrent('what the app does for a later part belongs to the request', async () => {
      const { traceId } = await call(app, 'POST', `${prefix}/tools`)
      const logs = await app.collector.waitFor(() =>
        app.collector.logs.filter((log) => log.traceId === traceId),
      )
      expect(logs.map(({ message }) => message)).toEqual([LATER_WORK])
    })

    test.concurrent('a caller that leaves a subscription ends it, and that is no failure', async () => {
      const { caller, span } = await call(app, 'GET', `${prefix}/silence`, LEAVE_MS)
      expect(span.failed).toBe(false)
      // Without headers the caller waited until it left
      expectNear(span.answeredMs, Math.min(caller.headersMs, caller.endMs))
      expectNear(span.durationMs, caller.endMs)
    })

    test.concurrent('a stream that is not open-ended lasts until its last part as well', async () => {
      const { caller, span } = await call(app, 'GET', `${prefix}/export`)
      expectNear(span.durationMs, caller.endMs)
    })

    test.concurrent('a stream that breaks halfway fails its request with the error', async () => {
      const { traceId, span } = await call(app, 'GET', `${prefix}/broken`)
      expect(span).toMatchObject({ status: '200', failed: true })
      const errors = app.collector.spans
        .filter((each) => each.traceId === traceId)
        .flatMap(({ exceptions }) => exceptions.map((error) => error['exception.message']))
      expect(new Set(errors)).toEqual(new Set([BROKEN]))
    })

    test.concurrent.each([
      ['GET', '/order'],
      ['POST', '/order'],
      ['GET', '/export'],
    ])('%s %s is an ordinary answer, so nothing says when it began', async (method, path) => {
      const { span } = await call(app, method, prefix + path)
      expect(span).toMatchObject({ status: '200', answeredMs: undefined })
    })

    test.skipIf(!hasSockets)(
      'a WebSocket began when it was accepted, and lasts until it is closed',
      async () => {
        const { status, answeredMs, durationMs, failed } = await connect(app)
        expect({ status, failed }).toEqual({ status: '101', failed: false })
        expect(durationMs - answeredMs!).toBeGreaterThan(LEAVE_MS / 2)
      },
    )
  })
}
