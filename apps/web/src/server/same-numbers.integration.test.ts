import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { treaty } from '@elysia/eden'
import { measureTraffic } from '@vittas/alerts'
import type {
  Dimension,
  FixedRange,
  PageAddress,
  RouteGroup,
  TimelineQuery,
  TraceSummary,
  UsageKind,
} from '@vittas/contracts'
import { monthOf, type RequestRecord, type Span } from '@vittas/core'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  requestSpan,
  storeTraces,
} from '@vittas/testing'
import { createTestApp, signUp } from './test-app'

/*
 * Every page reads the same requests with a query of its own. This makes up traffic, counts it in TypeScript, and compares.
 * The night is the one in which the clocks of Europe go back, and it goes over midnight.
 */

const MINUTE = 60_000
const FROM = Date.UTC(2026, 9, 24, 21, 7)
const TO = Date.UTC(2026, 9, 25, 5, 7)
const RANGE: FixedRange = `${FROM}-${TO}`
const TRACES = 1_500
/** Nothing at all arrives for this long */
const SILENCE = { from: Date.UTC(2026, 9, 25, 0, 50), to: Date.UTC(2026, 9, 25, 1, 40) }

/** The same traffic every time, so a failure can be looked into */
function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
  return { next, oneOf: <Item>(items: readonly Item[]) => items[Math.floor(next() * items.length)]! }
}
const random = randomFrom(7)

const ENVIRONMENTS = ['production', 'production', 'staging']
const VERSIONS = ['1.4.0', '1.5.0']
const STATUSES = ['200', '200', '200', '201', '302', '404', '500']

/** Somewhere around the period, and often right at one of its ends */
function startOfTrace() {
  const at = random.next()
  if (at < 0.02) return random.oneOf([FROM - 1, FROM, TO - 1, TO])
  const startMs = Math.floor(FROM - 30 * MINUTE + random.next() * (TO - FROM + 60 * MINUTE))
  return startMs >= SILENCE.from && startMs < SILENCE.to ? SILENCE.to : startMs
}

const durationMs = () => Math.exp(random.next() * 8)

function answered(path: string, status: string, span: Partial<Span>): Span {
  const failed = status === '500'
  return requestSpan({
    durationMs: durationMs(),
    failed,
    exceptions: failed ? [exceptionIn('load', `No ${path}`)] : [],
    ...span,
    attributes: {
      'http.route': path,
      'http.response.status_code': status,
      'http.response.body.size': String(Math.floor(random.next() * 5_000)),
      ...span.attributes,
    },
  })
}

/** One of everything that the pages keep apart */
function madeUpTrace(): [Span, ...Span[]] {
  const shared = {
    environment: random.oneOf(ENVIRONMENTS),
    serviceVersion: random.oneOf(VERSIONS),
    startMs: startOfTrace(),
  }
  const kind = random.next()
  if (kind < 0.1) return [answered('/health', random.oneOf(['200', '200', '500']), shared)]
  if (kind < 0.2)
    return [
      answered('/events', '200', {
        ...shared,
        attributes: { 'fw.answered_ms': '3', 'http.response.header.content-type': 'text/event-stream' },
      }),
    ]
  if (kind < 0.3) {
    const failed = random.next() < 0.2
    const job = {
      service: 'mails',
      name: 'send-mail',
      layer: 'job',
      kind: 'consumer',
      attributes: {},
    } as const
    return [{ ...requestSpan({ ...shared, ...job, durationMs: durationMs(), failed }), attributes: {} }]
  }
  const root = answered(random.oneOf(['/orders', '/products']), random.oneOf(STATUSES), shared)
  if (root.attributes['http.route'] !== '/orders') return [root]
  const inside = { ...shared, traceId: root.traceId, startMs: root.startMs + 1 }
  const call = {
    ...inside,
    name: 'POST',
    kind: 'client',
    layer: 'external',
    parentSpanId: root.spanId,
  } as const
  const outgoing = requestSpan({ ...call, durationMs: 1 })
  return [
    root,
    outgoing,
    answered('/stock', random.oneOf(STATUSES), {
      ...inside,
      service: 'stock',
      parentSpanId: outgoing.spanId,
    }),
  ]
}

const isJob = ({ route }: RequestRecord) => route.method === 'JOB'
const isHealthCheck = ({ route }: RequestRecord) => route.path === '/health'

const VALUE_OF: Record<Dimension, (request: RequestRecord) => string> = {
  service: ({ entry }) => entry.service,
  route: ({ route }) => route.id,
  method: ({ route }) => route.method,
  code: ({ statusCode }) => String(statusCode ?? 0),
  version: ({ entry }) => entry.serviceVersion,
  environment: ({ entry }) => entry.environment,
  framework: ({ entry }) => entry.framework,
}
const PARTS: Dimension[] = ['service', 'route', 'version', 'framework']

const HAS_STATUS: Record<NonNullable<TimelineQuery['status']>, (request: RequestRecord) => boolean> = {
  error: ({ failed }) => failed,
  '4xx': ({ statusCode }) => statusCode !== null && statusCode >= 400 && statusCode < 500,
  ok: (request) =>
    !request.failed && (isJob(request) || (request.statusCode !== null && request.statusCode < 400)),
}

type Filter = Omit<TimelineQuery, 'range' | 'q'>

let db: Awaited<ReturnType<typeof createTestDatabases>>
let project: Awaited<ReturnType<typeof createTestProject>>['project']
let cookie = ''
/** Everything that was stored */
let all: RequestRecord[] = []
let traces: Awaited<ReturnType<typeof storeTraces>> = []
const routeIds = new Map<string, string>()

const pages = () =>
  treaty(createTestApp(db), { headers: { cookie }, parseDate: false }).api.projects({ project: project.slug })

/** What a page has to count with these filters */
function counted({ status, ...only }: Filter, by?: Dimension) {
  const everyCall = PARTS.some((part) => part === by || only[part] !== undefined)
  const wantsJobs = only.method === 'JOB'
  return all.filter(
    (request) =>
      request.entry.startMs >= FROM &&
      request.entry.startMs < TO &&
      (everyCall || request.isRoot) &&
      (only.route !== undefined || by === 'route' || isJob(request) === wantsJobs) &&
      (only.route !== undefined || !isHealthCheck(request)) &&
      (!status || HAS_STATUS[status](request)) &&
      Object.entries(only).every(([name, value]) => VALUE_OF[name as Dimension](request) === String(value)),
  )
}

const failuresIn = (requests: RequestRecord[]) => requests.filter(({ failed }) => failed).length

/** The same that `quantileExact` of ClickHouse gives */
const exact = (requests: RequestRecord[], level: number) =>
  requests.map((request) => request.durationMs).sort((a, b) => a - b)[Math.floor(requests.length * level)]!

/** Percentiles are within 1% */
const isClose = (estimated: number, real: number) => Math.abs(estimated - real) <= real * 0.0101 + 1e-9

beforeAll(async () => {
  db = await createTestDatabases()
  cookie = await signUp(createTestApp(db))
  project = (await createTestProject(db.postgres)).project
  traces = await storeTraces(db.clickhouse, project.id, Array.from({ length: TRACES }, madeUpTrace))
  all = traces.flatMap(({ requests }) => requests)
  for (const { route } of all) routeIds.set(route.path, route.id)
}, 60_000)
afterAll(() => db.drop())

const FILTERS: [string, () => Filter][] = [
  ['no filter', () => ({})],
  ['an environment', () => ({ environment: 'staging' })],
  ['a service that others call', () => ({ service: 'stock' })],
  ['a service in an environment', () => ({ service: 'shop', environment: 'production' })],
  ['failures', () => ({ status: 'error' })],
  ['refusals', () => ({ status: '4xx' })],
  ['what went well', () => ({ status: 'ok', service: 'shop' })],
  ['a status code', () => ({ code: 302 })],
  ['a version', () => ({ version: '1.5.0' })],
  ['background jobs', () => ({ method: 'JOB' })],
  ['a route with streams', () => ({ route: routeIds.get('/events')! })],
  ['a route that is a health check', () => ({ route: routeIds.get('/health')! })],
  ['a route that only services call', () => ({ route: routeIds.get('/stock')!, status: 'error' })],
]

describe('every page has the same numbers', () => {
  test.each(FILTERS)('with %s', async (_name, filterOf) => {
    const filter = filterOf()
    const query = { range: RANGE, ...filter }
    const requests = counted(filter)
    expect(requests.length).toBeGreaterThan(10)
    const [timeline, points, traffic, spent, list] = await Promise.all([
      pages().timeline.get({ query }),
      pages().points.get({ query }),
      pages().traffic.get({ query }),
      pages()['time-spent'].get({ query }),
      pages().requests.get({ query }),
    ])
    expect(points.data!.total).toBe(requests.length)
    expect(list.data!.total).toBe(requests.length)
    const { stats } = traffic.data!
    expect([stats.count, stats.errorRate]).toEqual([requests.length, failuresIn(requests) / requests.length])
    for (const [level, estimated] of [
      [0.5, stats.p50!],
      [0.95, stats.p95!],
      [0.99, stats.p99!],
    ] as const)
      expect({ level, close: isClose(estimated, exact(requests, level)) }).toEqual({ level, close: true })

    const { buckets, bucketMs } = timeline.data!
    const inBucket = (ts: number) =>
      requests.filter(({ entry }) => entry.startMs >= ts && entry.startMs < ts + bucketMs)
    expect(buckets.map(({ ts, count, errors }) => [ts, count, errors])).toEqual(
      buckets.map(({ ts }) => [ts, inBucket(ts).length, failuresIn(inBucket(ts))]),
    )
    expect(
      buckets.every(({ count, p95, ts }) =>
        count === 0 ? p95 === null : isClose(p95!, exact(inBucket(ts), 0.95)),
      ),
    ).toBe(true)
    expect(spent.data!.buckets.map(({ ts, count }) => [ts, count])).toEqual(
      buckets.map(({ ts, count }) => [ts, count]),
    )
    const classOf = (digit: number) =>
      requests.filter(({ statusCode }) => Math.floor((statusCode ?? 0) / 100) === digit).length
    const answers = traffic.data!.buckets.map(({ answers }) => answers)
    const sumOf = (name: keyof (typeof answers)[number]) => answers.reduce((sum, one) => sum + one[name], 0)
    expect([sumOf('success'), sumOf('redirect'), sumOf('clientError'), sumOf('serverError')]).toEqual(
      [2, 3, 4, 5].map(classOf),
    )
  })

  test('in every way to split them', async () => {
    for (const by of Object.keys(VALUE_OF) as Dimension[]) {
      const { data } = await pages().breakdown.get({ query: { range: RANGE, by } })
      const expected = Object.entries(Object.groupBy(counted({}, by), VALUE_OF[by])).map(
        ([name, requests = []]) => [name, [requests.length, failuresIn(requests) / requests.length]],
      )
      expect(
        Object.fromEntries(data!.groups.map(({ name, count, errorRate }) => [name, [count, errorRate]])),
      ).toEqual(Object.fromEntries(expected))
    }
  })

  test('on the overview, which also says what it left out', async () => {
    for (const environment of [undefined, 'staging']) {
      const only = environment ? { environment } : {}
      const { stats, leftOut, services, healthChecks } = (
        await pages().overview.get({ query: { range: RANGE, ...only } })
      ).data!
      expect([stats.count, leftOut]).toEqual([
        counted(only).length,
        counted({ ...only, method: 'JOB' }).length,
      ])
      const everyCall = (service: string) => counted({ ...only, service }).length
      const jobs = counted({ ...only, service: 'mails', method: 'JOB' })
      expect(services.map(({ service, requests, jobs }) => [service, requests?.count, jobs?.count])).toEqual([
        ['mails', undefined, jobs.length],
        ['shop', everyCall('shop'), undefined],
        ['stock', everyCall('stock'), undefined],
      ])
      const checks = counted({ ...only, route: routeIds.get('/health')! })
      expect(healthChecks).toEqual({ count: checks.length, failures: failuresIn(checks) })
    }
  })

  test('in the lists of routes and on the page of each', async () => {
    const listed = async (list: RouteGroup) =>
      (await pages().routes.get({ query: { range: RANGE, list } })).data!.routes
    const lists = await Promise.all((['routes', 'internal', 'healthChecks'] as const).map(listed))
    expect(lists.map((routes) => routes.map(({ path }) => path).toSorted())).toEqual([
      ['/events', '/orders', '/products'],
      ['/stock'],
      ['/health'],
    ])
    for (const { id, count, errorRate, p95, streams } of lists.flat()) {
      const requests = counted({ route: id })
      expect([count, errorRate]).toEqual([requests.length, failuresIn(requests) / requests.length])
      expect(isClose(p95, exact(requests, 0.95))).toBe(true)
      expect(streams?.count ?? 0).toBe(requests.filter(({ streamMs }) => streamMs !== null).length)
      const { route } = (
        await pages()
          .routes({ route: id })
          .get({ query: { range: RANGE } })
      ).data!
      expect([route.count, route.errorRate, route.p95]).toEqual([count, errorRate, p95])
    }
  })

  test('on the map of services, which shows every call between them', async () => {
    const { data } = await pages()['service-map'].get({ query: { range: RANGE } })
    expect(data!.calls).toEqual([{ from: 'shop', to: 'stock' }])
  })

  test('in the list of requests, where going through all pages shows each request once', async () => {
    for (const sort of ['time', 'duration'] as const) {
      const seen: TraceSummary[] = []
      for (let page: PageAddress | null | undefined; page !== null;) {
        const query = { range: RANGE, sort, environment: 'staging', ...(page && { page }) }
        const { items, next, start } = (await pages().requests.get({ query })).data!
        expect(start).toBe(seen.length)
        seen.push(...items)
        page = next
      }
      const expected = counted({ environment: 'staging' })
      expect(seen.map(({ id }) => id).toSorted()).toEqual(
        expected.map(({ entry }) => entry.traceId).toSorted(),
      )
      const values = seen.map(({ ts, duration }) => (sort === 'time' ? ts : duration))
      expect(values).toEqual(values.toSorted((a, b) => b - a))
    }
  })

  test('in alert rules, at every minute of the night', async () => {
    const route = routeIds.get('/stock')!
    const rules = [
      { metric: 'errorRate', threshold: 5, environment: null, routeId: null, windowMinutes: 15 },
      { metric: 'p95', threshold: 500, environment: 'staging', routeId: null, windowMinutes: 60 },
      { metric: 'errorRate', threshold: 5, environment: null, routeId: route, windowMinutes: 30 },
    ] as const
    for (const rule of rules) {
      const range = { from: FROM + 60 * MINUTE, to: TO - MINUTE, stepMinutes: 1 }
      const only = {
        ...(rule.environment && { environment: rule.environment }),
        ...(rule.routeId && { route }),
      }
      const requests = counted(only)
      const expected = (ts: number) => {
        const from = ts + MINUTE - rule.windowMinutes * MINUTE
        const inside = requests.filter(({ entry }) => entry.startMs >= from && entry.startMs < ts + MINUTE)
        const isAffected = (request: RequestRecord) =>
          rule.metric === 'p95' ? request.durationMs > rule.threshold : request.failed
        return inside.length > 0
          ? { requests: inside.length, affected: inside.filter(isAffected).length }
          : null
      }
      const points = await measureTraffic(db, project, rule, range)
      expect(points).toHaveLength((range.to - range.from) / MINUTE + 1)
      expect(points.map(({ ts, reading }) => [ts, reading?.counted ?? null])).toEqual(
        points.map(({ ts }) => [ts, expected(ts)]),
      )
    }
  })

  test('in the usage, which counts all that arrived on the day it arrived', async () => {
    const { data } = await pages().usage.get({ query: { month: monthOf(Date.now()) } })
    const sumOf = (kind: UsageKind) => data!.days.reduce((sum, { kinds }) => sum + kinds[kind].records, 0)
    expect({
      request: sumOf('request'),
      job: sumOf('job'),
      error: sumOf('error'),
      span: sumOf('span'),
    }).toEqual({
      request: all.filter((request) => !isJob(request)).length,
      job: all.filter(isJob).length,
      error: traces.flatMap(({ exceptions }) => exceptions).length,
      span: traces.flatMap(({ spans }) => spans).length,
    })
  })
})
