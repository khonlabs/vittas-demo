import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  always,
  type CollectedSpan,
  launchTracedApp,
  runTracedApp,
  sizesOf,
  type TracedApp,
} from '@vittas/testing/traced-app'

const CONSUMED = ['  middleware LocaleMiddleware', '  middleware requestId']
const member: RequestInit = {
  method: 'POST',
  body: '{"amount":1}',
  headers: { 'content-type': 'application/json', role: 'member' },
}

describe.each([
  ['bun', 'Express'],
  ['node', 'Express'],
  ['bun', 'Fastify'],
  ['node', 'Fastify'],
] as const)('NestJS app on %s with %s', (runtime, platform) => {
  let bank: Bun.Server<undefined>
  let app: TracedApp

  beforeAll(async () => {
    bank = Bun.serve({ port: 0, fetch: () => Response.json({ paid: true }) })
    app = await launchTracedApp(`${import.meta.dir}/app.ts`, {
      runtime,
      env: { BANK_URL: `http://127.0.0.1:${bank.port}`, FASTIFY: platform === 'Fastify' ? '1' : '' },
    })
  })
  afterAll(async () => {
    await app[Symbol.asyncDispose]()
    await bank.stop(true)
  })

  test.concurrent('one request shows every layer in the order it passed them', async () => {
    const { body, outline, spans } = await app.request('/orders/7/pay', member)
    expect(JSON.parse(body)).toEqual({ data: { id: 7, paid: true } })
    expect(always(outline)).toEqual([
      'request POST /orders/:id/pay',
      '  guard verifySignature',
      ...CONSUMED,
      '  guard RolesGuard',
      '  middleware TimingInterceptor',
      '    middleware EnvelopeInterceptor',
      '      pipe ParseIntPipe param id',
      '      handler OrdersController.pay',
      '        provider OrdersService.pay',
      '          provider BankClient.charge',
      `            external GET 127.0.0.1:${bank.port}/charges/:id`,
    ])
    const natives = new Map(spans.map((span) => [span.name, span.native]))
    expect(natives.get('RolesGuard')).toBe('guard')
    expect(natives.get('EnvelopeInterceptor')).toBe('interceptor')
    expect(natives.get('OrdersController.pay')).toBe('controller method')
    expect(natives.get('BankClient.charge')).toBe('@Injectable provider')
    expect(spans.find((span) => span.kind === 'server')!.resource['fw.name']).toBe('nestjs')
  })

  test.concurrent('the request span has how many bytes came in and went out', async () => {
    const [paid, missing] = await Promise.all([
      app.request('/orders/7/pay', member),
      app.request('/orders/404'),
    ])
    expect(sizesOf(paid)).toEqual(['{"amount":1}'.length, paid.body.length])
    expect(sizesOf(missing)).toEqual([0, missing.body.length])
  })

  test.concurrent('a request with a method that few apps use has the pattern of its route too', async () => {
    const { outline } = await app.request('/orders/7', { ...member, method: 'COPY' })
    expect(outline[0]).toBe('request COPY /orders/:id')
  })

  test.concurrent('a guard that rejects is the last step and is not an app error', async () => {
    const { status, outline, spans } = await app.request('/orders/7/pay', { method: 'POST' })
    expect(status).toBe(403)
    expect(always(outline).at(-1)).toBe('  guard RolesGuard')
    expect(spans.some((span) => span.failed || span.exceptions.length)).toBe(false)
  })

  test.concurrent('invalid input points at the pipe and says which part of the input it was', async () => {
    const { status, outline, spans } = await app.request('/orders/x')
    expect(status).toBe(400)
    expect(always(outline).at(-1)).toBe('    pipe ParseIntPipe param id')
    const pipe = spans.find((span) => span.name === 'ParseIntPipe param id')!
    expect(pipe.attributes['error.type']).toBe('BadRequestException')
    expect(spans.some((span) => span.failed)).toBe(false)
  })

  test.concurrent(
    'an error is recorded once in the layer where it happened, with the app stack',
    async () => {
      const [missing, broken] = await Promise.all([app.request('/orders/404'), app.request('/orders/500')])
      expect(missing.status).toBe(404)
      expect(missing.spans.some((span) => span.failed)).toBe(false)
      expect(broken.status).toBe(500)
      const recorded = broken.spans.filter((span) => span.exceptions.length > 0)
      expect(recorded.map((span) => span.name)).toEqual(['OrdersService.find'])
      expect(recorded[0]!.exceptions[0]!['exception.message']).toBe('The database did not answer')
      expect(recorded[0]!.exceptions[0]!['exception.stacktrace']).toMatch(/at (OrdersService\.)?find .*tests/)
    },
  )

  test.concurrent(
    'an Observable is timed until its last value, and a Subject stays the same object',
    async () => {
      const [watched, same] = await Promise.all([
        app.request('/orders/7/watch'),
        app.request('/orders/changes/same'),
      ])
      expect(JSON.parse(watched.body)).toEqual({ id: 7 })
      for (const name of ['OrdersController.watch', 'OrdersService.watch']) {
        expect(watched.spans.find((span) => span.name === name)!.durationMs).toBeGreaterThan(4)
      }
      expect(JSON.parse(same.body)).toEqual({ same: true })
    },
  )

  test.concurrent(
    'a provider created for every request is measured, and excluded routes have no middleware',
    async () => {
      const { outline } = await app.request('/cart')
      expect(outline).toContain('  provider new CartController')
      expect(outline).toContain('      provider CartService.load')
      expect(outline).toContain('  middleware ArrowMiddleware')
      expect(outline.join()).not.toContain('LocaleMiddleware')
    },
  )

  test.concurrent(
    'a guard from `mixin()`, a param decorator, factories, values and arrow functions all show, by the name they were written with',
    async () => {
      const { body, outline, spans } = await app.request('/account')
      expect(JSON.parse(body)).toEqual({ id: 1, balance: 100, entries: 2 })
      expect(always(outline).slice(-9)).toEqual([
        '  guard AuthGuard',
        '  middleware TimingInterceptor',
        '    pipe currentUser',
        '    handler AccountController.show',
        '      provider AccountService.show',
        '        provider StripeClient.balance',
        '        provider MailClient.send',
        '        provider AdoptionsService.dispatchEvent',
        '        provider LedgerClient.total',
      ])
      expect(spans.find((span) => span.layer === 'handler')!.attributes['fw.module']).toBe('AccountModule')
    },
  )

  test.concurrent(
    'invalid input lists the declared fields and the rules they broke, without anything the caller sent',
    async () => {
      const { status, spans } = await app.request('/account/orders', {
        method: 'POST',
        body: JSON.stringify({
          amount: 'secret',
          lines: [{ quantity: 1 }, { quantity: 'secret' }],
          secret: 1,
        }),
        headers: { 'content-type': 'application/json' },
      })
      expect(status).toBe(400)
      const pipe = spans.find((span) => span.name === 'ValidationPipe body')!
      expect(pipe.attributes['fw.invalid']!.split('\n').toSorted()).toEqual([
        'body.amount: isInt',
        'body.lines.*.quantity: isInt',
        'body: undeclared field',
      ])
      expect(JSON.stringify(spans.map((span) => [span.attributes, span.exceptions]))).not.toContain('secret')
    },
  )

  test.concurrent(
    'an exception filter is a step, and an error that it turns into an answer does not fail the request',
    async () => {
      const { status, body, outline, spans } = await app.request('/account/frozen')
      expect([status, JSON.parse(body)]).toEqual([409, { frozen: true }])
      expect(always(outline).at(-1)).toBe('  middleware AccountFrozenFilter')
      expect(spans.find((span) => span.kind === 'server')!.failed).toBe(false)
    },
  )

  test.concurrent(
    'a guard without a class and a middleware class with an arrow function work as they do without the SDK',
    async () => {
      const { status, headers } = await fetch(`${app.url}/cart`)
      expect([status, headers.get('x-arrow')]).toEqual([200, 'yes'])
    },
  )

  test.concurrent(
    'what a factory or a value gives is traced, and the classes, callbacks and listeners in it stay the same',
    async () => {
      const { body, outline } = await app.request('/account/untouched')
      expect(JSON.parse(body)).toEqual({ target: true, serialize: true, listeners: 0, files: true })
      expect(outline).toContain('      provider Repository.close')
    },
  )

  test.concurrent('what the logger of NestJS prints shows up at the step that wrote it', async () => {
    const [paid, broken] = await Promise.all([
      app.request('/orders/7/pay', member),
      app.request('/orders/500'),
    ])
    const logsOf = ({ spans }: typeof paid) =>
      app.collector.waitFor(() => app.collector.logs.filter((log) => log.traceId === spans[0]!.traceId))
    const [charging, ...rest] = await logsOf(paid)
    expect(rest).toEqual([])
    expect(charging).toMatchObject({
      level: 'warn',
      logger: 'OrdersService',
      message: 'Charging the card, asked 1 times',
      spanId: paid.spans.find((span) => span.name === 'OrdersService.pay')!.id,
      attributes: { id: '7' },
    })
    const [failure] = await logsOf(broken)
    expect(failure).toMatchObject({
      level: 'error',
      logger: 'ExceptionsHandler',
      message: 'Error: The database did not answer',
      attributes: { 'exception.type': 'Error', 'exception.message': 'The database did not answer' },
    })
  })

  test.concurrent('a logger of the app that extends the one of NestJS is heard as well', async () => {
    const { outline, spans } = await app.request('/orders/7/refund', { method: 'POST' })
    expect(always(outline).at(-1)).toBe('      provider OrdersService.refund')
    const [log] = await app.collector.waitFor(() =>
      app.collector.logs.filter(({ traceId }) => traceId === spans[0]!.traceId),
    )
    expect(log).toMatchObject({ level: 'warn', logger: 'Audit', message: 'Money went back' })
  })

  test.concurrent('a line belongs to the step that logs, and a logger is no step itself', async () => {
    const { outline, spans } = await app.request('/account/notes')
    expect(outline.join()).not.toContain('LineLogger')
    const lines = await app.collector.waitFor(() => {
      const found = app.collector.logs.filter(({ traceId }) => traceId === spans[0]!.traceId)
      return found.length === 2 ? found : undefined
    })
    const writer = spans.find(({ name }) => name === 'NotesService.write')!
    expect(lines.map(({ message, spanId }) => [message, spanId])).toEqual([
      ['Written by a class', writer.id],
      ['Written by what a factory made', writer.id],
    ])
  })

  test.concurrent('a guard and an interceptor that are plain objects are no steps', async () => {
    const { status, outline } = await app.request('/account/notes')
    expect(status).toBe(200)
    // A guard that takes long is shown, and a slow machine can make it take long
    expect(always(outline).filter((line) => !line.endsWith('guard anonymous guard'))).toEqual([
      'request GET /account/notes',
      '  guard verifySignature',
      ...CONSUMED,
      '  middleware TimingInterceptor',
      '    handler AccountController.write',
      '      provider NotesService.write',
    ])
  })

  test.concurrent('an exception of nestjs-zod says which fields were wrong, and not the values', async () => {
    const { status, spans } = await app.request('/account/wrong-answer')
    expect(status).toBe(500)
    const [exception, ...rest] = spans.flatMap((span) => span.exceptions)
    expect(rest).toEqual([])
    expect(exception).toMatchObject({
      'exception.type': 'ZodError',
      'exception.message': 'Invalid input at iban: Expected number',
    })
    expect(JSON.stringify(spans.map((span) => [span.attributes, span.exceptions]))).not.toContain('TH123')
  })

  test.concurrent('requests that share an Observable each have their own work in their trace', async () => {
    const requests = await Promise.all([
      app.request('/orders/prices/now'),
      app.request('/orders/prices/later'),
    ])
    for (const { spans } of requests)
      expect(spans.filter(({ name }) => name === 'OrdersService.loadPrices')).toHaveLength(1)
  })

  test.concurrent('a pipe that cannot be changed still answers what is wrong', async () => {
    const { status, body } = await app.request('/account/strict', { ...member, body: '{"amount":"x"}' })
    expect(status).toBe(400)
    expect(JSON.parse(body).message).toContain('amount must be an integer number')
  })

  test.concurrent('a method that a constructor listens with can be taken off again later', async () => {
    const response = await fetch(`${app.url}/cart/listeners`)
    expect(await response.json()).toEqual({ left: 0 })
  })

  test.concurrent(
    'work that a request starts and that never ends is soon not a part of it anymore',
    async () => {
      const { spans } = await app.request('/orders/rates/live')
      const [{ traceId, startNano }] = spans as [CollectedSpan]
      await Bun.sleep(8_000)
      const calls = app.collector.spans.filter(
        (span) => span.traceId === traceId && span.layer === 'external',
      )
      expect(calls.length).toBeGreaterThan(5)
      for (const call of calls) expect(Number(call.startNano - startNano) / 1e6).toBeLessThan(5_500)
      const lines = app.collector.logs.filter(({ message }) => message === 'The rates are new')
      expect(new Set(lines.map((line) => line.traceId))).toEqual(new Set([traceId, '']))
    },
  )

  test.concurrent('every run of a scheduled job is its own trace', async () => {
    const [job] = await app.collector.waitFor((spans) => spans.filter((span) => span.layer === 'job'))
    expect(job).toMatchObject({
      name: 'CleanupService.removeExpired',
      native: '@Interval',
      parentId: undefined,
    })
  })
})

test.concurrent.each(['bun', 'node'] as const)(
  'an app that NestJS could not start on %s sends why',
  async (runtime) => {
    const { code, collector } = await runTracedApp(`${import.meta.dir}/crash-app.ts`, { runtime })
    expect(code).toBe(1)
    expect(collector.spans.filter((span) => span.attributes['fw.uncaught'])).toMatchObject([
      {
        name: 'NestJS startup',
        exceptions: [
          {
            'exception.message': 'Cannot reach the database',
            'exception.stacktrace': expect.stringContaining('new Database'),
          },
        ],
      },
    ])
    expect(collector.logs.at(-1)).toMatchObject({ level: 'error', logger: 'ExceptionHandler' })
  },
)
