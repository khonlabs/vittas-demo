import { expect, test } from 'bun:test'
import type { Deploy, ErrorDetail, IssueDetail, Span, TraceDetail, TraceMetrics } from '@vittas/contracts'
import { errorMarkdown, issueMarkdown, traceMarkdown } from './markdown'

const URL = 'https://vittas.example.com/page'
const NOON = Date.UTC(2026, 11, 26, 12)
const SECOND = 1000

const DEPLOY: Deploy = {
  id: 'd1',
  service: 'shop',
  environment: 'production',
  version: '1.4.0',
  previousVersion: '1.3.0',
  ts: NOON,
  source: 'reported',
  commit: 'ab12cd3',
  message: 'Load items one by one',
  author: 'Mali',
  filesChanged: ['src/orders.ts'],
}

const ERROR: ErrorDetail = {
  group: {
    fingerprint: 'f1',
    type: 'TypeError',
    message: 'Order 42 is not a function\nsee `orders`',
    service: 'shop',
    environment: 'production',
    layer: 'provider',
    native: '',
    thrownIn: 'OrdersService.find',
    routeId: 'r1',
    method: 'GET',
    path: '/orders/:id',
    count: 12,
    firstSeen: NOON,
    lastSeen: NOON + 60 * SECOND,
    trend: [],
    status: 'open',
    impact: 'failed',
    reopenedAt: null,
    worsenedAt: null,
    suspectDeploy: DEPLOY,
  },
  issueId: null,
  stack: [
    { fn: 'OrdersService.find', file: 'src/orders.ts', line: 8, inApp: true },
    { fn: 'next', file: 'node_modules/router/index.js', line: 1, inApp: false },
  ],
  rawMessages: [],
  grouping: { type: 'TypeError', message: null, place: [], route: null },
  learned: false,
  buckets: [],
  bucketMs: SECOND,
  occurrences: { count: 12, uncaught: 0, versions: [], routes: [] },
  deployBefore: DEPLOY,
  elsewhere: [],
  process: { host: '', runtime: '', uptimeMs: 0 },
  requests: { total: 12, failed: 11 },
  logsBefore: [
    {
      ts: NOON + 59 * SECOND,
      level: 'warn',
      service: 'shop',
      version: '1.4.0',
      environment: 'production',
      logger: '',
      message: 'Cache is cold',
      traceId: 't1',
      spanId: null,
      attributes: {},
    },
  ],
  traces: [],
}

const span = (id: string, parentId: string | null, more: Partial<Span> = {}): Span => ({
  id,
  parentId,
  service: 'shop',
  framework: 'nestjs',
  name: id,
  layer: 'handler',
  native: '',
  queued: false,
  start: 0,
  duration: 10,
  self: 10,
  failed: false,
  error: null,
  attributes: {},
  ...more,
})

test('an error reads as a report on its own: what, where, why and what led to it', () => {
  expect(errorMarkdown(ERROR, URL)).toBe(`# TypeError

> Order 42 is not a function
> see \`orders\`

- Service: shop on production
- Route: \`GET /orders/:id\`
- Thrown in: \`OrdersService.find\`
- 12 times in the last 24 hours, 11 requests failed because of it
- First seen 2026-12-26 12:00 UTC, last seen 2026-12-26 12:01 UTC
- It started right when shop 1.4.0 on production was deployed

## Stack trace

\`\`\`
at OrdersService.find (src/orders.ts:8)
... and 1 library frame
\`\`\`

## Likely cause

It started with shop 1.4.0 on production, deployed at 2026-12-26 12:00 UTC, commit ab12cd3. That is unlikely to be chance.

> Load items one by one

Files it changed:

- src/orders.ts

## Logs before it

\`\`\`
1.00 s before  WARN  Cache is cold
\`\`\`

[Open in Vittas](${URL})
`)
})

test('a deploy that an error has nothing to do with is a date and no cause', () => {
  const group = { ...ERROR.group, firstSeen: NOON + 1436 * 60 * SECOND, suspectDeploy: null }
  const text = errorMarkdown({ ...ERROR, group }, URL)
  expect(text).toContain('- It started 23 h 56 min after shop 1.4.0 on production was deployed\n')
  expect(text).not.toContain('Likely cause')
})

test('an error that came back or began to do harm says since when', () => {
  const back = { ...ERROR.group, reopenedAt: NOON + 600 * SECOND }
  expect(errorMarkdown({ ...ERROR, group: back }, URL)).toContain(
    `- Came back 2026-12-26 12:10 UTC, after it was resolved
- It started 10 min after shop 1.4.0`,
  )
  const worse = { ...back, worsenedAt: NOON + 1200 * SECOND }
  expect(errorMarkdown({ ...ERROR, group: worse }, URL)).toContain(
    `- Requests fail because of it since 2026-12-26 12:20 UTC. The app handled it until then
- It started 20 min after shop 1.4.0`,
  )
})

test('an error says what it did, as far as that is known', () => {
  const textOf = (impact: ErrorDetail['group']['impact']) =>
    errorMarkdown({ ...ERROR, group: { ...ERROR.group, impact } }, URL)
  expect(textOf('handled')).toContain('The app handled it, and no request failed because of it.')
  expect(textOf('unknown')).toContain('No request or job around it has arrived.')
  expect(errorMarkdown({ ...ERROR, requests: { total: 0, failed: 0 } }, URL)).not.toContain('0 requests')
})

test('an issue comes with its measurements and the query that would fix it', () => {
  const issue: IssueDetail = {
    id: 'i1',
    kind: 'repeated_query',
    fingerprint: 'f',
    title: 'GET /orders runs the same query 24 times',
    status: 'open',
    service: 'shop',
    environment: 'production',
    routeId: 'r1',
    impact: null,
    evidence: [
      {
        id: 'E1',
        type: 'repeated_query',
        traceId: 't1',
        statement: 'SELECT * FROM items WHERE order_id = $1',
        count: 24,
        totalMs: 96,
      },
    ],
    suspectDeploy: null,
    firstSeen: NOON,
    lastSeen: NOON,
    reopenedAt: null,
    worsenedAt: null,
    recoveredAt: null,
    deployBefore: null,
  }
  const text = issueMarkdown(issue, URL)
  expect(text).toContain('- The same query ran 24 times in one request, 96 ms in total: `SELECT * FROM')
  expect(text).toContain('```sql\nSELECT * FROM items WHERE order_id = ANY($1)\n```')
  expect(text).not.toContain('Likely cause')
})

const TRACE: TraceDetail = {
  trace: {
    id: 't1',
    routeId: 'r1',
    method: 'GET',
    path: '/orders',
    service: 'shop',
    environment: 'production',
    version: '1.4.0',
    ts: NOON,
    duration: 80,
    openFor: null,
    status: 500,
    failed: true,
    layers: {},
    fingerprint: 'f1',
    sampled: true,
  },
  spans: [
    span('GET /orders', null, { layer: 'request', duration: 80, failed: true }),
    span('OrdersService.list', 'GET /orders', {
      failed: true,
      error: { type: 'TypeError', message: 'boom', stack: [], fingerprint: 'f1' },
    }),
    ...Array.from({ length: 6 }, (_, i) =>
      span(`q${i}`, 'OrdersService.list', {
        layer: 'db',
        attributes: { 'db.query.text': 'SELECT 1' },
      }),
    ),
  ],
  deploy: null,
  routeP50: 40,
}

test('a request shows its steps as a tree, with the error and repeated queries as one line', () => {
  const text = traceMarkdown(TRACE, {}, URL)
  expect(text).toContain('- Status: 500, took 80 ms. This route usually takes 40 ms.')
  expect(text).toContain('## TypeError\n\n> boom\n\nThrown in `OrdersService.list`')
  expect(text).toContain(
    [
      '- `GET /orders` 80 ms failed',
      '  - `OrdersService.list` 10 ms failed with TypeError',
      '    - `SELECT 1` 60 ms, ran 6 times',
    ].join('\n'),
  )
  expect(text).not.toContain('## Logs')
  expect(text).not.toContain('## Measured')
})

test('a stream says when it was answered and how long it stayed open', () => {
  const stream = { ...TRACE.trace, status: 200, duration: 40, openFor: 295_000 }
  expect(traceMarkdown({ ...TRACE, trace: stream }, {}, URL)).toContain(
    '- Status: 200, answered in 40 ms, then open for 4 min 55 s. This route usually takes 40 ms.',
  )
  // Plain OpenTelemetry only knows the whole length
  const unknown = { ...TRACE, trace: { ...stream, duration: 0 }, routeP50: 0 }
  expect(traceMarkdown(unknown, {}, URL)).toContain('- Status: 200, open for 4 min 55 s.\n')
})

test('a request comes with what it measured and how its process did', () => {
  const metrics: TraceMetrics = {
    measured: [
      {
        name: 'email.duration',
        description: '',
        unit: 'ms',
        service: 'shop',
        ts: NOON,
        spanId: null,
        attributes: { template: 'receipt' },
        value: 1200,
      },
    ],
    processes: [
      {
        service: 'shop',
        instance: 'shop-1',
        readings: [
          {
            name: 'process.memory.usage',
            description: '',
            unit: 'By',
            attributes: {},
            value: 900_000_000,
            usual: 300_000_000,
          },
        ],
      },
    ],
  }
  const text = traceMarkdown(TRACE, { metrics }, URL)
  expect(text).toContain('## Measured in this request\n\n- email.duration (template: receipt): 1.20 s')
  expect(text).toContain('## The process of shop at that time\n\n- Memory: 900 MB. 3.0× the usual 300 MB')
})

test('text of the app that has a code fence in it cannot end the one around it', () => {
  const [log] = ERROR.logsBefore
  const logsBefore = [{ ...log!, message: '```js' }]
  expect(errorMarkdown({ ...ERROR, logsBefore }, URL)).toContain('````\n1.00 s before  WARN  ```js\n````')
})
