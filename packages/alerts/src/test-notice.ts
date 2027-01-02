import type {
  AlertDeploy,
  AlertError,
  AlertIssue,
  Evidence,
  IssuesNotice,
  LevelNotice,
  TrafficCondition,
} from '@vittas/contracts'

/* Notices for the tests. Each test only gives the part it is proving. */

export const AT = Date.UTC(2026, 11, 25, 7, 2)
export const MIN = 60_000
const PROJECT = { slug: 'talad-shop', name: 'Talad Shop' }

export const DEPLOY: AlertDeploy = {
  id: 'd1',
  service: 'catalog-api',
  environment: 'production',
  version: '2.4.0',
  previousVersion: '2.3.1',
  ts: AT - 5 * MIN,
  message: 'Join prices',
  author: 'Ann',
}

export const SLOW_PRODUCTS: TrafficCondition = {
  metric: 'p95',
  environment: 'production',
  routeId: 'a1b2',
  threshold: 300,
  windowMinutes: 15,
}

/** Response time went over the limit, and still is */
export const levelNotice = (overrides: Partial<LevelNotice> = {}): LevelNotice => ({
  event: 'firing',
  test: false,
  project: PROJECT,
  rule: { name: 'Slow products', route: 'GET /products', condition: SLOW_PRODUCTS },
  incident: { start: AT, end: null, peak: 512.4 },
  deploys: [DEPLOY],
  errors: [],
  ...overrides,
})

export const downNotice = (overrides: Partial<LevelNotice> = {}) =>
  levelNotice({
    rule: { name: 'Site', route: null, condition: { metric: 'down' } },
    incident: { start: AT, end: null, peak: 1 },
    address: {
      url: 'https://shop.example.com/health',
      reason: 'HTTP 503',
      checks: [true, true, false].map((up, minute) => ({ ts: AT + (minute - 2) * MIN, up })),
    },
    ...overrides,
  })

export const errorOf = (overrides: Partial<AlertError> = {}): AlertError => ({
  fingerprint: 'f0',
  title: 'TypeError: boom',
  service: 'order-api',
  version: '1.8.0',
  environment: 'production',
  route: 'POST /orders',
  count: 1,
  ...overrides,
})

type Exception = Extract<Evidence, { type: 'exception' }>

/** A new error, which was thrown once */
export const newError = (
  { message = 'boom', stack = [] }: Partial<Exception> = {},
  overrides: Partial<AlertIssue> = {},
): AlertIssue => ({
  id: 'i0',
  kind: 'error',
  fingerprint: 'f0',
  title: `TypeError: ${message}`,
  service: 'order-api',
  environment: 'production',
  route: 'POST /orders',
  impact: 'failed',
  times: 1,
  evidence: [
    {
      id: 'E1',
      type: 'exception',
      traceId: 't1',
      fingerprint: 'f0',
      exceptionType: 'TypeError',
      message,
      thrownIn: 'OrderController.create',
      count: null,
      stack,
    },
  ],
  firstSeen: AT,
  reopenedAt: null,
  worsenedAt: null,
  suspectDeploy: null,
  ...overrides,
})

/** A route that a deploy made slower */
export const SLOWER: AlertIssue = {
  id: 'i1',
  kind: 'latency_regression',
  fingerprint: 'f1',
  title: 'GET /products slowed from 90 ms to 480 ms',
  service: 'catalog-api',
  environment: 'production',
  route: 'GET /products',
  impact: null,
  times: null,
  evidence: [
    {
      id: 'E2',
      type: 'metric',
      metric: 'p95',
      label: 'GET /products',
      unit: 'ms',
      before: 90,
      after: 480,
      sampleSize: { before: 812, after: 240 },
    },
    {
      id: 'E3',
      type: 'repeated_query',
      traceId: 't2',
      statement: 'select * from prices where product_id = $1',
      count: 40,
      totalMs: 310,
    },
  ],
  firstSeen: AT,
  reopenedAt: null,
  worsenedAt: null,
  suspectDeploy: DEPLOY,
}

export const issuesNotice = (...issues: AlertIssue[]): IssuesNotice => ({
  event: 'newIssues',
  test: false,
  project: PROJECT,
  rule: {
    name: 'New ones',
    route: null,
    condition: {
      metric: 'newIssue',
      environment: null,
      routeId: null,
      kinds: ['error', 'latency_regression'],
    },
  },
  total: issues.length,
  issues,
})
