import type { AlertDeploy, AlertError, AlertNotice } from '@vittas/contracts'

/* Notices for the tests. Each test only gives the part it is proving. */

export const AT = Date.UTC(2026, 11, 25, 7, 2)
export const MIN = 60_000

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

/** Response time went over the limit, and still is */
export const noticeOf = (overrides: Partial<AlertNotice> = {}): AlertNotice => ({
  event: 'firing',
  test: false,
  project: { slug: 'talad-shop', name: 'Talad Shop' },
  rule: {
    name: 'Slow products',
    metric: 'p95',
    environment: 'production',
    routeId: 'a1b2',
    route: 'GET /products',
    threshold: 300,
    windowMinutes: 15,
  },
  incident: { start: AT, end: null, peak: 512.4 },
  deploys: [DEPLOY],
  errors: [],
  ...overrides,
})

export const errorOf = (overrides: Partial<AlertError> = {}): AlertError => ({
  fingerprint: 'f0',
  title: 'TypeError: boom',
  type: 'TypeError',
  message: 'boom',
  service: 'order-api',
  version: '1.8.0',
  environment: 'production',
  route: 'POST /orders',
  count: 1,
  stack: [],
  suspectDeploy: null,
  ...overrides,
})

export const newErrors = (...errors: AlertError[]): Partial<AlertNotice> => ({
  rule: {
    name: 'New ones',
    metric: 'newError',
    environment: null,
    routeId: null,
    route: null,
    threshold: 1,
    windowMinutes: 15,
  },
  incident: { start: AT, end: null, peak: errors.length },
  deploys: [],
  errors,
})

export const DOWN: Partial<AlertNotice> = {
  rule: {
    name: 'Site',
    metric: 'down',
    environment: null,
    routeId: null,
    route: null,
    threshold: 1,
    windowMinutes: 15,
  },
  incident: { start: AT, end: null, peak: 1 },
  address: {
    url: 'https://shop.example.com/health',
    reason: 'HTTP 503',
    checks: [true, true, false].map((up, minute) => ({ ts: AT + (minute - 2) * MIN, up })),
  },
}
