import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each([
  ['bun', 'express'],
  ['node', 'express'],
  ['bun', 'express-4'],
  ['node', 'express-4'],
] as const)('an Express app with the SDK, on %s with %s', (runtime, library) => {
  let traced: TracedApp
  let plain: TracedApp
  beforeAll(async () => {
    const launch = (env: Record<string, string>) =>
      launchTracedApp(`${import.meta.dir}/same-app.ts`, { runtime, env: { EXPRESS: library, ...env } })
    ;[traced, plain] = await Promise.all([launch({}), launch({ OTEL_SDK_DISABLED: 'true' })])
  })
  afterAll(() => Promise.all([traced, plain].map((app) => app[Symbol.asyncDispose]())))

  const ask = async ({ url }: TracedApp, name: string) =>
    (await fetch(`${url}/${encodeURIComponent(name)}`)).json()

  test('every case answers the same as without it', async () => {
    const names = (await ask(plain, 'cases')) as string[]
    const answersOf = async (app: TracedApp) => {
      const answers: Record<string, unknown> = {}
      // One after the other, because some change all of Express
      for (const name of [...names, 'unhandled']) answers[name] = await ask(app, name)
      return answers
    }
    const [withSdk, without] = await Promise.all([answersOf(traced), answersOf(plain)])
    expect(withSdk).toEqual(without)
    expect(without.unhandled).toEqual([])
    expect(traced.logs).not.toContain('[vittas]')
    // The SDK was really on
    await traced.collector.waitFor((spans) => spans)
  })
})

test('the stack of an error still says how the request got there', async () => {
  await using app = await launchTracedApp(`${import.meta.dir}/app.ts`, { runtime: 'node' })
  const { spans } = await app.request('/reports/daily')
  const { exceptions } = spans.find((span) => span.layer === 'handler')!
  // Node.js lists 10 callers, and the SDK may be one of them for each function of Express
  const callers = exceptions[0]!['exception.stacktrace']!.split('\n').slice(1)
  expect(callers.slice(0, 6).filter((line) => !line.includes('node_modules'))).toHaveLength(2)
})
