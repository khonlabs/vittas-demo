import { describe, expect, test } from 'bun:test'
import { runTracedApp } from '@vittas/testing/traced-app'

const APP = `${import.meta.dir}/crash-app.ts`
const run = (runtime: 'bun' | 'node', env: Record<string, string>) => runTracedApp(APP, { runtime, env })
const crash = async (runtime: 'bun' | 'node', CRASH: string) => {
  const { code, collector } = await run(runtime, { CRASH })
  return { code, ...collector, uncaught: collector.spans.filter((span) => span.attributes['fw.uncaught']) }
}

describe.each(['bun', 'node'] as const)('an app that crashes on %s', (runtime) => {
  test.concurrent.each(['throws', 'rejects'])(
    'sends the error that ended it and what it did before: %s',
    async (how) => {
      const { code, uncaught, spans, logs } = await crash(runtime, how)
      expect(code).toBe(1)
      expect(uncaught).toHaveLength(1)
      expect(uncaught[0]).toMatchObject({
        parentId: undefined,
        failed: true,
        exceptions: [
          {
            'exception.type': 'Error',
            'exception.message': 'No value for DATABASE_URL',
            'exception.stacktrace': expect.stringContaining('connect'),
          },
        ],
        resource: {
          'process.runtime.name': runtime,
          'process.runtime.version': expect.stringMatching(/^\d+\.\d+/),
          'host.name': expect.any(String),
        },
      })
      expect(spans.map((span) => span.name)).toContain('migrate')
      expect(logs.map((log) => log.message)).toContain('starting')
    },
  )

  test.concurrent.each(['leaves work behind', 'forgets to wait'])(
    'the error belongs to the job that started the work: %s',
    async (how) => {
      const { code, uncaught, spans } = await crash(runtime, how)
      expect(code).toBe(1)
      const job = spans.find((span) => span.name === 'import')!
      expect(uncaught).toMatchObject([
        { parentId: job.id, exceptions: [{ 'exception.message': 'No value for DATABASE_URL' }] },
      ])
    },
  )

  test.concurrent('something thrown that is not an error is sent as well', async () => {
    const { code, uncaught } = await crash(runtime, 'rejects without an error')
    expect(code).toBe(1)
    expect(uncaught[0]!.exceptions[0]!['exception.message']).toContain('no error at all')
  })

  test.concurrent('an app that ends itself after a crash still decides how', async () => {
    const { code, uncaught, logs } = await crash(runtime, 'exits after its own handler')
    expect(code).toBe(3)
    expect(uncaught).toHaveLength(1)
    expect(logs.at(-1)!.message).toContain('closing')
  })

  test.concurrent('an app that gives up while it starts still sends its logs', async () => {
    const { code, uncaught, logs } = await crash(runtime, 'gives up')
    expect([code, uncaught]).toEqual([1, []])
    expect(logs.map((log) => log.message)).toEqual(['starting'])
  })

  test.concurrent('an app that handles its rejections goes on, and nothing counts as a crash', async () => {
    const { code, uncaught, logs } = await crash(runtime, 'handles its rejections')
    expect([code, uncaught]).toEqual([0, []])
    expect(logs.map((log) => log.message)).toEqual(['starting', 'handled', 'still running'])
  })

  test.concurrent.each([
    'returns a failure that it handled',
    'returns a failure that it handled, from a bound function',
  ])('a failure that a function handled does not end the app when its caller ignores it: %s', async (how) => {
    const { code, uncaught, logs } = await crash(runtime, how)
    expect([code, uncaught]).toEqual([0, []])
    expect(logs.map((log) => log.message)).toEqual(['starting', 'handled'])
  })

  test.concurrent('an error in the log of the app lists the same callers as without the SDK', async () => {
    const callersIn = ({ logs }: { logs: string }) =>
      [...logs.matchAll(/at (?:async )?(\w+) \(.*crash-app/g)].map(([, name]) => name)
    const how = 'logs who called'
    const [measured, plain] = await Promise.all([
      run(runtime, { CRASH: how }),
      run(runtime, { WITHOUT_SDK: how }),
    ])
    expect(callersIn(measured)).toEqual(callersIn(plain))
    expect(callersIn(measured)).toContain('welcome')
  })

  test.concurrent.each(['throws', 'rejects', 'rejects without an error'])(
    'ends and prints the same as without the SDK: %s',
    async (how) => {
      const [measured, plain] = await Promise.all([
        run(runtime, { CRASH: how }),
        run(runtime, { WITHOUT_SDK: how }),
      ])
      expect([measured.code, measured.logs]).toEqual([plain.code, plain.logs])
    },
  )

  test.concurrent.each(['cleans up when it is done', 'goes on when it is done'])(
    'an app that ends by itself does so as without the SDK, and loses nothing: %s',
    async (how) => {
      const [{ code, logs, collector }, plain] = await Promise.all([
        run(runtime, { CRASH: how }),
        run(runtime, { WITHOUT_SDK: how }),
      ])
      expect([code, logs]).toEqual([plain.code, plain.logs])
      expect(collector.spans.map((span) => span.name)).toEqual(['migrate'])
      expect(`${collector.logs.map((log) => log.message).join('\n')}\n`).toBe(plain.logs)
    },
  )

  test.concurrent('a script behind a firewall that drops everything still ends soon', async () => {
    // Reserved for documentation, so nobody answers. Some networks refuse it at once.
    const env = { CRASH: 'is done', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://192.0.2.1:4318' }
    const startedAt = performance.now()
    expect((await run(runtime, env)).code).toBe(0)
    expect(performance.now() - startedAt).toBeLessThan(7_000)
  })

  test.concurrent('a receiver that does not answer does not hold up a crash for long', async () => {
    // Counts from when the app begins to send, because a busy machine can take seconds to start it
    let sendingSince = Number.POSITIVE_INFINITY
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open: () => void (sendingSince = Math.min(sendingSince, performance.now())),
        data() {},
      },
    })
    const env = { CRASH: 'throws', OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${silent.port}` }
    const { code } = await run(runtime, env)
    silent.stop(true)
    expect(code).toBe(1)
    expect(performance.now() - sendingSince).toBeLessThan(4_000)
  })
})
