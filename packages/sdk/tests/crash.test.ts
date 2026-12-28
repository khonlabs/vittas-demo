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

  test.concurrent(
    'a failure that a function handled does not end the app when its caller ignores it',
    async () => {
      const { code, uncaught, logs } = await crash(runtime, 'returns a failure that it handled')
      expect([code, uncaught]).toEqual([0, []])
      expect(logs.map((log) => log.message)).toEqual(['starting', 'handled', 'still running'])
    },
  )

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

  test.concurrent('a receiver that does not answer does not hold up a crash for long', async () => {
    const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
    const startedAt = performance.now()
    const env = { CRASH: 'throws', OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${silent.port}` }
    const { code } = await run(runtime, env)
    silent.stop(true)
    expect(code).toBe(1)
    expect(performance.now() - startedAt).toBeLessThan(4_000)
  })
})
