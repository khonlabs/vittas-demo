import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { toRows } from '@vittas/clickhouse'
import { DEFAULT_SAMPLING_POLICY, type ProjectConnection, type SamplingPolicy } from '@vittas/contracts'
import { assembleTrace, decideSampling, type SamplingDecision, type Span } from '@vittas/core'
import { schema } from '@vittas/postgres'
import { createTestDatabases, exceptionIn } from '@vittas/testing'
import type { App } from './app'
import { projectFor } from './queries/access'
import { cookieOf, createTestApp } from './test-app'

/* Runs over HTTP against the real app and real databases. The tests follow the order of a first install. */

const ORIGIN = 'http://vittas.lan:3000'
const OWNER = {
  name: 'Dev',
  email: 'Dev@Example.com',
  password: 'correct-horse-battery',
}

let db: Awaited<ReturnType<typeof createTestDatabases>>
let app: App
let cookie = ''
let organization: string

const api = () => treaty(app, { headers: { cookie }, parseDate: false }).api
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request(`${ORIGIN}/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'vittas.lan:3000', origin: ORIGIN, ...headers },
      body: JSON.stringify(body),
    }),
  )
const get = (path: string) =>
  app.fetch(new Request(`${ORIGIN}/api${path}`, { headers: { cookie, host: 'vittas.lan:3000' } }))

beforeAll(async () => {
  db = await createTestDatabases()
  app = createTestApp(db)
})
afterAll(() => db.drop())

describe('first install', () => {
  test('without any account, the web app knows that the first person has to sign up', async () => {
    expect((await api().session.get()).data).toMatchObject({ needsSetup: true, canSignUp: true, user: null })
    expect((await api().projects.get()).status).toBe(401)
  })

  test('when two people sign up first at once, only one becomes the operator', async () => {
    const responses = await Promise.all([
      post('/sign-up', OWNER),
      post('/sign-up', { ...OWNER, email: 'other@example.com' }),
    ])
    expect(responses.map((r) => r.status)).toEqual([200, 200])
    const operators = await db.postgres.query.user.findMany({ where: { isOperator: true } })
    expect(operators).toHaveLength(1)
    cookie = cookieOf(responses[operators[0]!.email === 'other@example.com' ? 1 : 0]!)
    expect((await api().session.get()).data).toMatchObject({ needsSetup: false, user: { isOperator: true } })
  })

  test('a new account is in no organization, and can do nothing until it creates one', async () => {
    expect((await api().organizations.get()).data).toEqual([])
    expect((await api().projects.get()).data).toEqual([])
    const { data } = await api().organizations.post({ name: 'Backend' })
    expect((await api().organizations.get()).data).toMatchObject([{ name: 'Backend', role: 'owner' }])
    organization = data!.id
  })

  test('the library behind sign-in only offers what is used, because the rest would go around our own rules', async () => {
    expect((await post('/auth/sign-up/email', { ...OWNER, email: 'new@example.com' })).status).toBe(404)
    expect((await post('/auth/update-user', { name: 'x'.repeat(5000) }, { cookie })).status).toBe(404)
    expect((await get('/auth/list-sessions')).status).toBe(404)
    const [owner] = await db.postgres.select().from(schema.user)
    const credentials = { email: owner!.email, password: OWNER.password }
    expect((await post('/auth/sign-in/email', credentials)).status).toBe(200)
  })

  test('another app on the same machine cannot change data for the user, even when the browser sends the cookie', async () => {
    const project = { name: 'From elsewhere' }
    const foreign = await post(`/organizations/${organization}/projects`, project, {
      cookie,
      origin: 'http://vittas.lan:8080',
    })
    expect([foreign.status, await foreign.json()]).toMatchObject([403, { detail: expect.any(String) }])
    expect(await db.postgres.$count(schema.project)).toBe(0)
  })
})

test('with https in PUBLIC_URL, signing in at a plain address says which address to open', async () => {
  const publicUrl = 'https://vittas.example.com'
  const secure = createTestApp(db, { publicUrl })
  const signIn = (origin: string) =>
    secure.fetch(
      new Request(`${origin}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: new URL(origin).host, origin },
        body: JSON.stringify(OWNER),
      }),
    )
  const refused = await signIn('http://192.168.1.20:3000')
  expect([refused.status, await refused.json()]).toMatchObject([
    403,
    { detail: expect.stringContaining(publicUrl) },
  ])
  // Browsers keep the cookie on this machine
  for (const origin of [publicUrl, 'http://localhost:3000'])
    expect((await signIn(origin)).status).not.toBe(403)
})

describe('requests that make no sense', () => {
  test('a character that the database cannot save is a problem of the request, not of Vittas', async () => {
    const refused = await post('/organizations', { name: 'Back\0end' }, { cookie })
    expect([refused.status, await refused.json()]).toMatchObject([422, { detail: expect.any(String) }])
    expect((await get('/projects/a%00b/overview')).status).toBe(422)
  })

  test('nothing is found at an ID that cannot exist', async () => {
    const { data } = await api().organizations({ organization }).projects.post({ name: 'Any' })
    expect((await get(`/projects/${data!.slug}/issues/abc`)).status).toBe(404)
    expect((await get(`/projects/${data!.slug}/deploys/abc`)).status).toBe(404)
  })
})

describe('projects', () => {
  test('a duplicate name gets a new slug, and the API key is shown once, on creation', async () => {
    const create = () => api().organizations({ organization }).projects.post({ name: 'Talad Shop' })
    const first = await create()
    const second = await create()
    expect([first.data?.slug, second.data?.slug]).toEqual(['talad-shop', 'talad-shop-2'])
    expect(first.data?.apiKey.secret).toStartWith(first.data!.apiKey.prefix)
    const [stored] = await db.postgres.select().from(schema.apiKey)
    expect(JSON.stringify(stored)).not.toContain(first.data!.apiKey.secret)
  })

  test('a slug that is cut off never ends with a dash, because nobody could save such a name again', async () => {
    const name = `${'a'.repeat(47)} shop`
    const { data } = await api().organizations({ organization }).projects.post({ name })
    expect(data?.slug).toBe('a'.repeat(47))
    expect((await api().projects({ project: data!.slug }).delete()).status).toBe(204)
  })

  describe('a slug that people change', () => {
    const create = async (name: string) =>
      (await api().organizations({ organization }).projects.post({ name })).data!.slug
    const change = (from: string, slug: string, name = 'Any name') =>
      api().projects({ project: from }).patch({ name, slug })
    /** The project that a link with this slug opens */
    const nameBehind = async (slug: string) => {
      const id = (await projectFor(db.postgres, (await api().session.get()).data!.user!.id, slug))?.project.id
      return (await api().projects.get()).data!.find((project) => project.id === id)?.name
    }

    afterEach(async () => {
      for (const { slug } of (await api().projects.get()).data!)
        if (!slug.startsWith('talad-shop') && slug !== 'any') await api().projects({ project: slug }).delete()
    })

    test('names the project in every link, and links from before still lead to it', async () => {
      const slug = await create('WIT X')
      expect(slug).toBe('wit-x')
      expect((await change(slug, 'witx', 'WITX')).status).toBe(204)
      const { data } = await api().projects.get()
      expect(data!.at(-1)).toMatchObject({ slug: 'witx', formerSlugs: ['wit-x'], name: 'WITX' })
      for (const link of ['witx', 'wit-x'])
        expect((await api().projects({ project: link }).activity.get()).status).toBe(200)

      // Also after another change, and for a page that was open with the old slug
      expect((await change('wit-x', 'wit')).status).toBe(204)
      for (const link of ['wit', 'witx', 'wit-x'])
        expect((await api().projects({ project: link }).activity.get()).status).toBe(200)
    })

    test('can go back to one from before, and a new name alone changes no link', async () => {
      await create('First')
      await change('first', 'second')
      await change('second', 'first')
      const formerSlugs = async () => (await api().projects.get()).data!.at(-1)!.formerSlugs
      expect(await formerSlugs()).toEqual(['second'])
      await change('first', 'first', 'Another name')
      expect(await formerSlugs()).toEqual(['second'])
      expect(await nameBehind('second')).toBe('Another name')
    })

    test('has to be free, and to fit in a link', async () => {
      await create('Taken')
      const own = await create('Own')
      const refused = await change(own, 'taken')
      expect(refused.status).toBe(409)
      expect(refused.error?.value).toMatchObject({ detail: expect.stringContaining('already has this slug') })
      for (const slug of [
        '',
        'With Spaces',
        'UPPER',
        '-shop',
        'shop-',
        'a--b',
        '../x',
        'ร้าน',
        'a'.repeat(61),
      ])
        expect((await change(own, slug)).status).toBe(422)
      expect(await nameBehind(own)).toBe('Own')
    })

    test('stays with links from before when a new project would get it, until someone gives it away', async () => {
      await create('Shop')
      await change('shop', 'old-shop', 'Old shop')
      expect(await create('Shop')).toBe('shop-2')
      expect(await nameBehind('shop')).toBe('Old shop')

      expect((await change('shop-2', 'shop', 'New shop')).status).toBe(204)
      expect(await nameBehind('shop')).toBe('New shop')
      expect(await nameBehind('old-shop')).toBe('Old shop')
    })

    test('keeps every one from before when two people change it at the same time', async () => {
      await create('Busy')
      await Promise.all([change('busy', 'one'), change('busy', 'two')])
      const { slug, formerSlugs } = (await api().projects.get()).data!.at(-1)!
      expect([slug, ...formerSlugs].toSorted()).toEqual(['busy', 'one', 'two'])
    })
  })

  test('without traces it says it is waiting, and an unknown slug gives 404', async () => {
    const { data } = await api().projects({ project: 'talad-shop' }).activity.get()
    expect(data).toEqual({ firstTrace: null, lastSeenAt: null })
    expect((await api().projects({ project: 'nope' }).activity.get()).status).toBe(404)
  })

  test('API keys can be created and revoked, and the receiver address matches the machine that serves the page', async () => {
    const project = api().projects({ project: 'talad-shop' })
    const { data: created } = await project['api-keys'].post({ name: 'production' })
    const response = await get('/projects/talad-shop/connection')
    const { endpoint, apiKeys } = (await response.json()) as ProjectConnection
    expect(endpoint).toBe('http://vittas.lan:4318')
    expect(apiKeys.map((key) => key.name)).toEqual(['First key', 'production'])
    expect(JSON.stringify(apiKeys)).not.toContain(created!.secret)

    const other = api().projects({ project: 'talad-shop-2' })
    expect((await other['api-keys']({ key: created!.id }).delete()).status).toBe(404)
    expect((await project['api-keys']({ key: created!.id }).delete()).status).toBe(204)
    expect((await project.connection.get()).data?.apiKeys).toHaveLength(1)
  })
})

describe('telemetry', () => {
  const now = Date.now()
  const root: Span = {
    traceId: 'a'.repeat(32),
    spanId: 'b'.repeat(16),
    parentSpanId: null,
    hasRemoteParent: false,
    instance: 'gateway-1',
    name: 'GET /orders/:id',
    kind: 'server',
    startMs: now - 60_000,
    durationMs: 100,
    service: 'gateway',
    serviceVersion: '1.1.0',
    environment: 'default',
    framework: 'express',
    layer: 'request',
    native: 'HTTP request',
    failed: true,
    statusMessage: '',
    attributes: {
      'http.request.method': 'GET',
      'http.route': '/orders/:id',
      'http.response.status_code': '500',
    },
    exceptions: [
      {
        type: 'TypeError',
        message: '2026-12-25',
        stacktrace: 'TypeError: x\n    at get (/srv/src/orders.ts:3:1)',
        process: { host: 'orders-1', runtime: 'node 22.15.0', uptimeMs: 5000 },
      },
    ],
  }
  const downstream: Span = {
    ...root,
    spanId: 'c'.repeat(16),
    parentSpanId: root.spanId,
    service: 'orders',
    framework: 'nestjs',
    durationMs: 60,
    startMs: root.startMs + 20.5,
    failed: false,
    attributes: { ...root.attributes, 'http.response.status_code': '200' },
    exceptions: [],
  }
  const fast: Span = {
    ...root,
    traceId: 'd'.repeat(32),
    durationMs: 10,
    failed: false,
    attributes: { 'http.request.method': 'POST', 'http.route': '/pay', 'http.response.status_code': '201' },
    exceptions: [],
  }
  const job: Span = {
    ...fast,
    traceId: 'e'.repeat(32),
    service: 'mailer',
    framework: 'nestjs',
    layer: 'job',
    kind: 'consumer',
    name: 'send-receipt',
    durationMs: 5000,
    attributes: {},
  }
  const receipt: Span = {
    ...job,
    spanId: 'f'.repeat(16),
    parentSpanId: job.spanId,
    layer: 'db',
    kind: 'client',
    name: 'SELECT receipts',
    durationMs: 4000,
    attributes: { 'db.system.name': 'postgresql' },
  }
  const shop = () => api().projects({ project: 'talad-shop' })
  const received = async (spans: [Span, ...Span[]], sampling: SamplingDecision) => {
    const project = (await db.postgres.query.project.findFirst({ where: { slug: 'talad-shop' } }))!
    const rows = toRows(project.id, assembleTrace(spans), sampling)
    await db.clickhouse.insert('requests', rows.requests)
    await db.clickhouse.insert('spans', rows.spans)
    await db.clickhouse.insert('exceptions', rows.exceptions)
  }
  const kept: SamplingDecision = { keep: true, reason: 'baseline' }
  const dropped: SamplingDecision = { keep: false, reason: null }

  beforeAll(async () => {
    const project = (await db.postgres.query.project.findFirst({ where: { slug: 'talad-shop' } }))!
    await received([root, downstream], kept)
    await received([fast], dropped)
    await received([job, receipt], kept)
    const common = {
      projectId: project.id,
      service: 'gateway',
      environment: 'default',
      source: 'detected' as const,
    }
    await db.postgres.insert(schema.deployment).values([
      { ...common, version: '1.0.0', deployedAt: new Date(now - 3 * 3_600_000) },
      { ...common, version: '1.1.0', deployedAt: new Date(now - 120_000) },
    ])
  })

  test('services and routes come from traces without registration', async () => {
    const { data } = await api().projects.get()
    const project = data!.find((p) => p.slug === 'talad-shop')!
    expect(project.services).toEqual([
      { id: 'gateway', framework: 'express', kind: 'http' },
      { id: 'mailer', framework: 'nestjs', kind: 'worker' },
      { id: 'orders', framework: 'nestjs', kind: 'http' },
    ])
    expect(project.routes).toHaveLength(4)
  })

  test('the overview counts requests where they enter the system, without background jobs and downstream services', async () => {
    const { data } = await shop().overview.get({ query: { range: '1h' } })
    expect(data?.stats).toMatchObject({ count: 2, errorRate: 0.5 })
    expect(data?.previous).toBeNull()
    expect(data?.services.map((s) => [s.service, s.count])).toEqual([
      ['gateway', 2],
      ['mailer', 1],
      ['orders', 1],
    ])
    expect(data?.services[0]?.layers).toEqual({ request: 25 })
  })

  test('the service map shows who calls whom and which data stores they use, only in this project', async () => {
    const { data } = await shop()['service-map'].get({ query: { range: '1h' } })
    expect(data).toEqual({
      calls: [{ from: 'gateway', to: 'orders' }],
      stores: [{ service: 'mailer', system: 'postgresql' }],
    })
    const secondShop = api().projects({ project: 'talad-shop-2' })
    const other = await secondShop['service-map'].get({ query: { range: '1h' } })
    expect(other.data).toEqual({ calls: [], stores: [] })
  })

  test('the chart, the dots and the list show the same requests for every filter', async () => {
    const { data: all } = await shop().requests.get({ query: {} })
    const pay = all!.items.find((r) => r.path === '/pay')!
    const { data: projects } = await api().projects.get()
    const called = projects!.flatMap((p) => p.routes).find((r) => r.service === 'orders')!
    const filters = [
      { query: {}, expected: 2 },
      { query: { status: 'error' as const }, expected: 1 },
      { query: { status: 'ok' as const }, expected: 1 },
      { query: { q: 'get /ord' }, expected: 1 },
      { query: { q: 'D'.repeat(8) }, expected: 1 },
      { query: { q: '%' }, expected: 0 },
      { query: { route: pay.routeId }, expected: 1 },
      { query: { route: called.id }, expected: 1 },
      { query: { service: 'mailer' }, expected: 1 },
      { query: { service: 'orders' }, expected: 1 },
    ]
    for (const { query, expected } of filters) {
      const [requests, points, timeline] = await Promise.all([
        shop().requests.get({ query }),
        shop().points.get({ query }),
        shop().timeline.get({ query }),
      ])
      expect([query, requests.data?.total]).toEqual([query, expected])
      expect(points.data?.id).toHaveLength(expected)
      expect(timeline.data?.buckets.reduce((sum, b) => sum + b.count, 0)).toBe(expected)
    }
  })

  test('sorts by duration in both directions, selects an area on the chart, and goes back to the last page when past the end', async () => {
    const slow = await shop().requests.get({ query: { sort: 'duration' } })
    expect(slow.data?.items.map((r) => r.duration)).toEqual([100, 10])
    const fast = await shop().requests.get({ query: { sort: 'duration', order: 'asc' } })
    expect(fast.data?.items.map((r) => r.duration)).toEqual([10, 100])
    const region = await shop().requests.get({ query: { from: now - 90_000, to: now, min: 50 } })
    expect(region.data?.items.map((r) => r.id)).toEqual([root.traceId])
    const beyond = await shop().requests.get({ query: { page: 9 } })
    expect(beyond.data).toMatchObject({ page: 1, total: 2 })
  })

  test('a trace shows every span in time order, the error, and the deploy that is probably related', async () => {
    const { data } = await shop().traces({ trace: root.traceId }).get()
    expect(data?.trace).toMatchObject({ method: 'GET', status: 500, failed: true, sampled: true })
    expect(data?.spans.map((s) => [s.service, s.start, s.self])).toEqual([
      ['gateway', 0, 40],
      ['orders', 20.5, 60],
    ])
    expect(data?.spans[0]?.error).toMatchObject({ type: 'TypeError', message: '2026-12-25' })
    expect(data?.deploy).toMatchObject({ service: 'gateway', version: '1.1.0', previousVersion: '1.0.0' })
  })

  test('a trace that sampling dropped still shows its summary, and an unknown trace gives 404', async () => {
    const { data } = await shop().traces({ trace: fast.traceId }).get()
    expect(data).toMatchObject({ trace: { sampled: false }, spans: [] })
    expect(
      (
        await shop()
          .traces({ trace: 'f'.repeat(32) })
          .get()
      ).status,
    ).toBe(404)
  })

  test('the first version seen does not count as a deploy', async () => {
    const { data } = await shop().timeline.get({ query: { range: '6h' } })
    expect(data?.deploys.map((d) => d.version)).toEqual(['1.1.0'])
  })

  test('a request and the job it queued are one trace, about the request unless sampling only kept the job', async () => {
    const add: Span = { ...fast, spanId: '1'.repeat(16), parentSpanId: fast.spanId, kind: 'producer' }
    const charge: Span = {
      ...job,
      spanId: '2'.repeat(16),
      parentSpanId: add.spanId,
      startMs: job.startMs + 9,
    }
    const receivedIn = (traceId: string, sampling: SamplingDecision) =>
      received(
        [
          { ...fast, traceId },
          { ...add, layer: 'external', traceId },
        ],
        sampling,
      ).then(() => received([{ ...charge, traceId }], kept))
    const [both, onlyJob] = ['3'.repeat(32), '4'.repeat(32)]
    await receivedIn(both, kept)
    await receivedIn(onlyJob, dropped)

    const whole = await shop().traces({ trace: both }).get()
    expect(whole.data?.trace).toMatchObject({ method: 'POST', path: '/pay', duration: 10 })
    expect(whole.data?.spans.map((s) => [s.layer, s.queued])).toEqual([
      ['request', false],
      ['external', false],
      ['job', true],
    ])
    const part = await shop().traces({ trace: onlyJob }).get()
    expect(part.data?.trace).toMatchObject({ method: 'JOB', duration: 5000 })
    expect(part.data?.spans.map((s) => [s.layer, s.queued])).toEqual([['job', false]])
  })
})

describe('sampling', () => {
  const policy: SamplingPolicy = { keepErrors: false, slowMs: 400, baselinePercent: 25 }
  const sampling = () => api().projects({ project: 'talad-shop-2' }).sampling

  test('a new project keeps every trace, saved settings read back, and other projects are not affected', async () => {
    expect((await sampling().get()).data).toEqual(DEFAULT_SAMPLING_POLICY)
    expect((await sampling().put(policy)).status).toBe(204)
    expect((await sampling().get()).data).toEqual(policy)
    const other = await api().projects({ project: 'talad-shop' }).sampling.get()
    expect(other.data).toEqual(DEFAULT_SAMPLING_POLICY)
    expect((await sampling().put({ ...policy, baselinePercent: 101 })).status).toBe(422)
  })

  test('the preview matches what the receiver really decides for every trace', async () => {
    const project = (await db.postgres.query.project.findFirst({ where: { slug: 'talad-shop-2' } }))!
    const request: Span = {
      traceId: '',
      spanId: 'b'.repeat(16),
      parentSpanId: null,
      hasRemoteParent: false,
      instance: 'gateway-1',
      name: 'GET /orders',
      kind: 'server',
      startMs: Date.now() - 60_000,
      durationMs: 100,
      service: 'gateway',
      serviceVersion: '',
      environment: 'default',
      framework: 'express',
      layer: 'request',
      native: '',
      failed: false,
      statusMessage: '',
      attributes: {},
      exceptions: [],
    }
    const crash: Span = {
      ...request,
      spanId: 'd'.repeat(16),
      parentSpanId: request.spanId,
      kind: 'internal',
      layer: 'provider',
      failed: true,
      attributes: { 'fw.uncaught': 'true' },
      exceptions: [exceptionIn('sendMail')],
    }
    // Every trace passes two services. The failures and slowness are in the downstream one, and some leave work behind that nobody catches the error of.
    const traces = Array.from({ length: 2_000 }, (_, i) => {
      const traceId = crypto.randomUUID().replaceAll('-', '')
      const slow = { durationMs: i % 5 === 0 ? 900 : 50, failed: i % 7 === 0 }
      // Some are connections that stay open for minutes, and a few of those were answered late
      const attributes = { 'http.response.status_code': '101', 'fw.answered_ms': i % 26 === 0 ? '900' : '40' }
      const stream = i % 13 === 0 && { durationMs: 300_000, attributes }
      return assembleTrace([
        { ...request, traceId, ...stream },
        { ...request, traceId, spanId: 'c'.repeat(16), parentSpanId: request.spanId, ...slow },
        ...(i % 11 === 0 ? [{ ...crash, traceId }] : []),
      ])
    })
    const rows = traces.map((trace) => toRows(project.id, trace, { keep: false, reason: null }))
    await db.clickhouse.insert(
      'requests',
      rows.flatMap(({ requests }) => requests),
    )
    await db.clickhouse.insert(
      'exceptions',
      rows.flatMap(({ exceptions }) => exceptions),
    )
    const onlyErrors: SamplingPolicy = { keepErrors: true, slowMs: 60_000, baselinePercent: 0 }

    for (const tried of [policy, { ...policy, keepErrors: true }, { ...policy, baselinePercent: 0 }]) {
      const decisions = traces.map((trace) => ({
        failed: decideSampling(trace, onlyErrors).keep,
        reason: decideSampling(trace, tried).reason,
      }))
      const count = (reason: string | null) => decisions.filter((d) => d.reason === reason).length
      expect((await sampling().preview.post(tried)).data).toEqual({
        total: 2_000,
        errors: count('error'),
        slow: count('slow'),
        baseline: count('baseline'),
        dropped: count(null),
        errorsTotal: decisions.filter((d) => d.failed).length,
        errorsLost: decisions.filter((d) => d.failed && !d.reason).length,
      })
    }
  })
})
