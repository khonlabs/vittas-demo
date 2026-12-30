import { describe, expect, test } from 'bun:test'
import { launchTracedApp } from '@vittas/testing/traced-app'

const APP = `${import.meta.dir}/app.ts`
const count = (text: string, part: string) => text.split(part).length - 1

describe.each(['bun', 'node'] as const)('app using the SDK on %s', (runtime) => {
  test.concurrent('waiting data is sent before exit, and the process ends with the same signal', async () => {
    await using app = await launchTracedApp(APP, { runtime })
    await fetch(app.url)
    expect(await app.stop('SIGTERM')).toBe('SIGTERM')
    expect(app.collector.spans.map((span) => span.name).toSorted()).toEqual(['GET /', 'handler'])
  })

  test.concurrent('an app that Jest tests sends nothing', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { JEST_WORKER_ID: '1' } })
    expect((await fetch(app.url)).ok).toBe(true)
    await app.stop('SIGTERM')
    expect(app.collector.spans).toEqual([])
  })

  test.concurrent('an app that handles signals itself still decides how it ends', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { OWN_SIGNAL_HANDLER: '1' } })
    await fetch(app.url)
    expect(await app.stop('SIGTERM')).toBe(3)
    expect(app.logs).toContain('database closed')
    expect(app.collector.spans).toHaveLength(2)
  })

  test.concurrent(
    'a server that exits as soon as it is closed loses nothing of its last second',
    async () => {
      await using app = await launchTracedApp(APP, { runtime, env: { CLOSES_SERVER: 'and exits' } })
      await fetch(app.url, { headers: { connection: 'close' } })
      expect(await app.stop('SIGTERM')).toBe(0)
      expect(app.collector.spans.map((span) => span.name).toSorted()).toEqual(['GET /', 'handler'])
    },
  )

  test.concurrent.each(['refuses', 'says nothing'])(
    'an app that is done ends soon, also when Vittas %s',
    async (how) => {
      const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
      const port = how === 'refuses' ? 1 : silent.port
      const env = {
        CLOSES_SERVER: 'and is done',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
      }
      await using app = await launchTracedApp(APP, { runtime, env })
      await fetch(app.url, { headers: { connection: 'close' } })
      const stoppedAt = performance.now()
      expect(await app.stop('SIGTERM')).toBe(0)
      expect(performance.now() - stoppedAt).toBeLessThan(4_000)
      silent.stop(true)
    },
  )

  test.concurrent(
    'an unreachable receiver does not slow the app or block its exit, and warns once',
    async () => {
      await using app = await launchTracedApp(APP, {
        runtime,
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1' },
      })
      const waitForWarning = async () => {
        while (!app.logs.includes('Cannot send data to http://127.0.0.1:1')) {
          const startedAt = performance.now()
          expect((await fetch(app.url)).status).toBe(200)
          expect(performance.now() - startedAt).toBeLessThan(500)
          await Bun.sleep(50)
        }
      }
      await waitForWarning()
      await fetch(app.url)
      await Bun.sleep(1_500)
      const stoppedAt = performance.now()
      await app.stop('SIGTERM')
      expect(performance.now() - stoppedAt).toBeLessThan(1_000)
      expect(count(app.logs, '[vittas]')).toBe(1)
    },
    30_000,
  )

  test.concurrent(
    'a gauge of the app that never answers does not hold up its end, nor the other metrics',
    async () => {
      await using app = await launchTracedApp(APP, { runtime, env: { SILENT_GAUGE: '1' } })
      const stoppedAt = performance.now()
      expect(await app.stop('SIGTERM')).toBe('SIGTERM')
      expect(performance.now() - stoppedAt).toBeLessThan(2_000)
      expect(app.collector.metrics).not.toBeEmpty()
    },
  )

  test.concurrent('a wrong key says to look up the key on the Connect page', async () => {
    await using app = await launchTracedApp(APP, {
      runtime,
      env: { OTEL_EXPORTER_OTLP_HEADERS: 'x-vittas-key=wrong' },
    })
    expect((await fetch(app.url)).status).toBe(200)
    await app.stop('SIGTERM')
    expect(app.logs).toContain('The API key is wrong')
  })

  test.concurrent('without a key the app works as usual and says how to set it', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { OTEL_EXPORTER_OTLP_HEADERS: '' } })
    expect((await fetch(app.url)).status).toBe(200)
    expect(count(app.logs, 'No API key is set')).toBe(1)
  })

  test.concurrent.each([
    ['read', '100%'],
    ['sent', 'vt_1%0A'],
  ])('a key that cannot be %s leaves the app unmeasured, but running', async (_, key) => {
    const env = { OTEL_EXPORTER_OTLP_HEADERS: `x-vittas-key=${key}` }
    await using app = await launchTracedApp(APP, { runtime, env })
    expect((await fetch(app.url)).status).toBe(200)
    expect(app.logs).toContain('Could not start. Your app keeps running')
  })

  test.concurrent('a warning does not reach an app whose console fails', async () => {
    const env = { BROKEN_CONSOLE: '1', OTEL_EXPORTER_OTLP_HEADERS: '' }
    await using app = await launchTracedApp(APP, { runtime, env })
    expect((await fetch(app.url)).status).toBe(200)
  })

  test.concurrent('console.trace shows the functions of the app, and none of ours', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { PRINTS_TRACE: '1' } })
    const [, firstFrame] = /placing an order\n\s+at (.+)/.exec(app.logs)!
    expect(firstFrame).toStartWith('placeOrder ')
  })

  test.concurrent(
    'a request whose caller left before the answer has no status, and did not fail',
    async () => {
      await using app = await launchTracedApp(APP, { runtime, env: { NEVER_ANSWERS: '1' } })
      const leaving = new AbortController()
      const answer = fetch(app.url, { signal: leaving.signal })
      while (!app.logs.includes('received')) await Bun.sleep(10)
      leaving.abort()
      await answer.catch(() => {})
      const [request] = await app.collector.waitFor((spans) => spans)
      expect(request!.attributes).toMatchObject({ 'http.route': '/', 'http.request.method': 'GET' })
      expect(request!.attributes['http.response.status_code']).toBeUndefined()
      expect(request!.failed).toBe(false)
    },
  )

  test.concurrent('a database driver that the app loads after the SDK has started still works', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { LATE_DRIVER: '1' } })
    expect(app.logs).toContain('Pool is a function')
  })

  test.concurrent('a database driver that only a dependency of the app can find is seen', async () => {
    await using app = await launchTracedApp(APP, { runtime, env: { HIDDEN_DRIVER: '1' } })
    const { outline } = await app.request('/')
    expect(outline).toEqual(['request GET /', '  handler handler', '    db pg.connect'])
  })
})

test('Bun.sql connects to the database whose address the app learns after the SDK has started', async () => {
  await using app = await launchTracedApp(APP, { env: { LATE_DATABASE: 'postgres://vault:5432/shop' } })
  expect(app.logs).toContain('Bun.sql connects to vault')
})

test('an app that already sets up OpenTelemetry keeps it, and the whole request goes to Vittas as well', async () => {
  await using app = await launchTracedApp(APP, { env: { OWN_PROVIDER: '1' } })
  await fetch(app.url)
  await app.stop('SIGTERM')
  // Its own provider prints what it gets
  expect(app.logs).toContain('name: "request"')
  expect(app.logs).not.toMatch(/handler|vittas/i)
  const names = app.collector.spans.map((span) => span.name)
  expect(names.sort()).toEqual(['GET /', 'handler'])
})
