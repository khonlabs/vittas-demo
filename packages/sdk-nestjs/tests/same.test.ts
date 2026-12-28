import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

const APP = `${import.meta.dir}/same-app.ts`

const COMBINATIONS = (['bun', 'node'] as const).flatMap((runtime) =>
  ['express', 'fastify'].map((platform) => ({ runtime, platform })),
)

describe.each(COMBINATIONS)(
  'a NestJS app with the SDK, on $runtime with $platform',
  ({ runtime, platform }) => {
    let traced: TracedApp
    let plain: TracedApp
    beforeAll(async () => {
      const env: Record<string, string> = platform === 'fastify' ? { FASTIFY: '1' } : {}
      const launch = (more: Record<string, string>) =>
        launchTracedApp(APP, { runtime, env: { ...env, ...more } })
      ;[traced, plain] = await Promise.all([launch({}), launch({ OTEL_SDK_DISABLED: 'true' })])
    })
    afterAll(() => Promise.all([traced, plain].map((app) => app[Symbol.asyncDispose]())))

    const answerOf = async ({ url }: TracedApp, path: string) => {
      const response = await fetch(url + path, { headers: { tenant: 'acme' } })
      const { date, ...headers } = Object.fromEntries(response.headers)
      return { status: response.status, headers, body: await response.text() }
    }

    test('every case answers the same as without it', async () => {
      const names = (await (await fetch(`${plain.url}/cases`)).json()) as string[]
      const answersOf = async (app: TracedApp) => {
        const answers: Record<string, unknown> = {}
        // One after the other, because some listen to the whole process
        for (const name of names) answers[name] = await answerOf(app, `/cases/${encodeURIComponent(name)}`)
        return answers
      }
      const [withSdk, without] = await Promise.all([answersOf(traced), answersOf(plain)])
      expect(withSdk).toEqual(without)
      expect(traced.logs).not.toContain('[vittas]')
    })

    test.concurrent.each([
      ['/denied', 403],
      ['/manual', 200],
      ['/own-answer', 202],
      ['/nowhere', 404],
      ['/errors/missing', 404],
      ['/errors/rate-limit', 500],
      ['/errors/not-found', 404],
      ['/errors/teapot', 418],
      ['/errors/object', 500],
      ['/errors/stream', 500],
      ['/errors/upstream', 200],
    ])('GET %s answers %i, as without it', async (path, status) => {
      const [withSdk, without] = await Promise.all([answerOf(traced, path), answerOf(plain, path)])
      expect(withSdk).toEqual(without)
      expect(withSdk.status).toBe(status)
    })

    test.concurrent('a guard that is a provider too has one step', async () => {
      const { spans } = await traced.request('/own-answer')
      const names = spans.map(({ name }) => name).filter((name) => name.startsWith('SessionGuard'))
      expect(names).toEqual(['SessionGuard'])
    })

    test.concurrent.each([
      ['a domain error that a filter answers with a 404', '/errors/missing', undefined],
      [
        'the 429 of another service, which NestJS answers with a 500',
        '/errors/rate-limit',
        'Too many tokens',
      ],
      ['an exception of NestJS with a 4xx', '/errors/not-found', undefined],
      ['an Observable that fails', '/errors/stream', 'The stream broke'],
      [
        'something that is not an error',
        '/errors/object',
        'Something that is not an Error was thrown, reason, iban',
      ],
    ])('the answer decides whether a request failed: %s', async (_, path, message) => {
      const { spans } = await traced.request(path)
      const request = spans.find((span) => span.kind === 'server')!
      expect([request.failed, request.statusMessage]).toEqual([message !== undefined, message ?? ''])
      const messages = spans.flatMap((span) => span.exceptions.map((error) => error['exception.message']))
      if (message) expect(messages).toEqual([message])
      expect(JSON.stringify(spans, (__, value) => (typeof value === 'bigint' ? 0 : value))).not.toContain(
        'TH123',
      )
    })
  },
)
