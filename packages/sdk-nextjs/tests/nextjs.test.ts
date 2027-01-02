import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { always, type CollectedSpan, outline, type TracedApp } from '@vittas/testing/traced-app'
import { launchNextApp } from './next-app'

const failed = (spans: CollectedSpan[]) =>
  spans.filter((span) => span.failed).map(({ name, exceptions }) => [name, exceptions.length])

const framesOf = (spans: CollectedSpan[]) =>
  spans
    .flatMap(({ exceptions }) => exceptions)
    .flatMap((exception) => exception['exception.stacktrace']!.split('\n').slice(1))
    .map((line) => line.trim())

/** The form sends the id of its action, as a browser without JavaScript does */
async function formOf({ url }: TracedApp, item: string) {
  const page = await (await fetch(`${url}/form`)).text()
  const form = new FormData()
  form.set(/\$ACTION_ID_\w+/.exec(page)![0], '')
  form.set('item', item)
  return { method: 'POST', body: form } satisfies RequestInit
}

describe.each([
  { runtime: 'node', mode: 'start' },
  { runtime: 'node', mode: 'standalone' },
  { runtime: 'bun', mode: 'start' },
] as const)('a Next.js app on $runtime, with $mode', (options) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchNextApp(options)
  }, 60_000)
  afterAll(() => app[Symbol.asyncDispose]())

  test.concurrent('a page is a step with the work of its components and of the proxy before it', async () => {
    const { status, outline, spans } = await app.request('/orders/7')
    expect(status).toBe(200)
    expect(always(outline)).toEqual([
      'request GET /orders/[id]',
      '  middleware proxy',
      '  handler page /orders/[id]',
      '    provider orders.find',
      '    provider generateMetadata /orders/[id]/page',
    ])
    expect(failed(spans)).toEqual([])
  })

  test.concurrent('an error in a page says where in the source it happened', async () => {
    const { status, spans } = await app.request('/orders/broken')
    expect(status).toBe(500)
    expect(failed(spans)).toEqual([
      ['orders.find', 1],
      ['page /orders/[id]', 0],
      ['GET /orders/[id]', 0],
    ])
    expect(framesOf(spans)[0]).toMatch(/^at (?:async )?find \(lib\/orders\.ts:10:\d+\)$/)
    expect(framesOf(spans).join('\n')).toMatch(/OrderPage \(app\/orders\/\[id\]\/page\.tsx:23:\d+\)/)
  })

  test.concurrent(
    'an error in a part of a page that comes later fails the request, although the answer has status 200',
    async () => {
      const { status, spans } = await app.request('/orders/late')
      expect(status).toBe(200)
      expect(failed(spans)).toEqual([
        ['page /orders/[id]', 1],
        ['GET /orders/[id]', 0],
      ])
      expect(framesOf(spans)[0]).toMatch(/Payments \(app\/orders\/\[id\]\/page\.tsx:/)
    },
  )

  test.concurrent('route handlers and API routes are named after their route', async () => {
    const outlines = await Promise.all(
      ['/api/thrown', '/api/legacy/7', '/items/a/b', '/old/7'].map(async (path) =>
        always((await app.request(path)).outline).filter((line) => !/load route|render/.test(line)),
      ),
    )
    expect(outlines).toEqual([
      ['request GET /api/thrown', '  handler GET /api/thrown'],
      ['request GET /api/legacy/[id]', '  handler GET /api/legacy/[id]'],
      ['request GET /items/[...slug]', '  handler page /items/[...slug]'],
      ['request GET /old/[id]', '  handler getServerSideProps'],
    ])
  })

  test.concurrent.each([
    [
      '/api/orders/7',
      [
        'request GET /api/orders/[id]',
        '  handler GET /api/orders/[id]',
        '    provider orders.find',
        '    provider after()',
        '      provider orders.find',
      ],
    ],
    // It goes on for 6 seconds before it calls something
    [
      '/api/report',
      [
        'request GET /api/report',
        '  handler GET /api/report',
        '    provider after()',
        '      provider orders.find',
      ],
    ],
  ])('what %s does in `after()` is a step of its request', async (path, expected) => {
    const [{ traceId }] = (await app.request(path)).spans as [CollectedSpan]
    // It runs after the answer, so it can be sent later than the request
    const spans = await app.collector.waitFor((all) => {
      const trace = all.filter((span) => span.traceId === traceId)
      return trace.some(({ name }) => name === 'after()') ? trace : undefined
    })
    expect(always(outline(spans))).toEqual(expected)
  })

  test.concurrent.each([
    ['/api/orders/broken', 'orders.find'],
    ['/api/legacy/fails', 'GET /api/legacy/[id]'],
    ['/api/thrown', 'GET /api/thrown'],
    ['/old/fails', 'getServerSideProps'],
    ['/old/broken', 'render /old/[id]'],
    ['/proxy-fails', 'proxy'],
  ])('%s fails in %s, with the error in one place', async (path, step) => {
    const { status, spans } = await app.request(path)
    expect(status).toBe(500)
    const own = spans.filter(({ exceptions }) =>
      exceptions.some((exception) => exception['exception.type'] !== 'ERR_HTTP_HEADERS_SENT'),
    )
    expect(own.map(({ name }) => name)).toEqual([step])
    // After this error Next.js sets status 404, which nobody gets, and Bun does not say what was sent
    if (step !== 'proxy' || options.runtime === 'node')
      expect(spans.find(({ kind }) => kind === 'server')!.failed).toBe(true)
  })

  test.concurrent(
    'a service that refuses input says which fields broke which rule, and never what was sent',
    async () => {
      const { status, spans } = await app.request('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ amount: 'my secret', mySecretField: 1 }),
      })
      expect(status).toBe(400)
      const step = spans.find(({ name }) => name === 'orders.check')!
      expect(step.attributes['fw.invalid']).toBe('amount: Expected number\nundeclared field')
      expect(step.exceptions[0]!['exception.message']).toBe(
        'Invalid input at amount: Expected number, undeclared field',
      )
      expect(JSON.stringify(spans.map(({ attributes, exceptions }) => [attributes, exceptions]))).not.toMatch(
        /my ?secret/i,
      )
    },
  )

  test.concurrent('a body that Next.js refuses for an API route is no failure of the app', async () => {
    const { status, spans } = await app.request('/api/legacy/7', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ "note": ',
    })
    expect(status).toBe(400)
    expect(failed(spans)).toEqual([])
    expect(spans.flatMap(({ exceptions }) => exceptions)).toEqual([])
  })

  test.concurrent('leaving a page with notFound or redirect is not an error', async () => {
    for (const [path, status] of [
      ['/gone', 404],
      ['/moved', 307],
      ['/old/none', 404],
      ['/denied', 401],
      ['/nothing', 404],
    ] as const) {
      const answer = await app.request(path, { redirect: 'manual' })
      expect([path, answer.status]).toEqual([path, status])
      expect(failed(answer.spans)).toEqual([])
    }
  })

  test.concurrent('a server action is a step, and fails the request when it throws', async () => {
    const good = await app.request('/form', await formOf(app, 'book'))
    expect(good.outline).toEqual([
      'request POST /form',
      '  handler server action',
      '    provider orders.place',
      '  handler page /form',
    ])
    const moved = await app.request('/form', { ...(await formOf(app, 'go')), redirect: 'manual' })
    expect(moved.status).toBe(303)
    expect(failed(moved.spans)).toEqual([])
    const bad = await app.request('/form', await formOf(app, 'bad'))
    expect(bad.status).toBe(500)
    expect(failed(bad.spans)).toEqual([
      ['orders.place', 1],
      ['server action', 0],
      ['POST /form', 0],
    ])
  })

  test.concurrent('requests at the same time keep their steps apart', async () => {
    const ids = Array.from({ length: 20 }, (_, index) => String(index))
    const traces = await Promise.all(
      ids.map((id) => app.request(id === '5' ? '/orders/broken' : `/orders/${id}`)),
    )
    expect(traces.map(({ spans }) => failed(spans).length)).toEqual(ids.map((id) => (id === '5' ? 3 : 0)))
    for (const { outline } of traces)
      expect(outline.filter((line) => line.includes('page /orders'))).toHaveLength(1)
  })

  test.concurrent(
    'a page that is made again after its answer fails on its own, and not its request',
    async () => {
      await Bun.sleep(1_000)
      const { status, spans } = await app.request('/aging')
      expect(status).toBe(200)
      const job = await app.collector.waitFor(() =>
        app.collector.spans.filter(({ name }) => name === 'render /aging'),
      )
      expect(job[0]!.traceId).toBe(spans[0]!.traceId)
      expect(framesOf(job)[0]).toMatch(/^at AgingPage \(app\/aging\/page\.tsx:8:/)
      expect(spans.find(({ kind }) => kind === 'server')!.failed).toBe(false)
    },
  )

  test.concurrent('files that the build made are not requests', async () => {
    const page = await (await fetch(`${app.url}/client`)).text()
    const file = /\/_next\/static\/[^"]+\.js/.exec(page)![0]
    await fetch(app.url + file)
    await app.request('/static')
    expect(
      app.collector.spans.some(({ name, attributes }) =>
        `${name}${attributes['url.path']}`.includes('_next'),
      ),
    ).toBe(false)
  })

  test.concurrent('logs of a page belong to its trace', async () => {
    const { spans } = await app.request('/orders/logged')
    await app.collector.waitFor(() =>
      app.collector.logs.filter(
        ({ message, traceId }) => message === 'Page of order logged' && traceId === spans[0]!.traceId,
      ),
    )
  })

  test.concurrent(
    'an error after the answer is in the log of its request once, fails only its step, and is no crash',
    async () => {
      const { spans } = await app.request('/api/later')
      const { traceId } = spans[0]!
      await app.collector.waitFor(() => app.collector.logs.filter((log) => log.message.includes('no mail')))
      const late = await app.collector.waitFor((all) =>
        all.filter((span) => span.traceId === traceId && span.name === 'after()'),
      )
      expect(late.flatMap(({ exceptions }) => exceptions.map((error) => error['exception.message']))).toEqual(
        ['no mail'],
      )
      const lines = app.collector.logs.filter((log) => log.traceId === traceId).map((log) => log.message)
      expect(lines.filter((line) => line.includes('no mail'))).toHaveLength(1)
      expect(lines.filter((line) => line.includes('nobody waits'))).toHaveLength(1)
      expect(failed(spans)).toEqual([])
      expect(app.collector.spans.filter(({ attributes }) => attributes['fw.uncaught'])).toEqual([])
    },
  )

  test.concurrent('the functions that instrumentation.ts already had still run', async () => {
    await app.request('/api/thrown')
    expect(app.logs).toContain('own onRequestError /api/thrown The bank said no')
    expect(app.logs).not.toContain('[vittas]')
  })
})
