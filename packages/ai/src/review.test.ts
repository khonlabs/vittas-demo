import { expect, test } from 'bun:test'
import type { Deploy, Evidence, Explanation } from '@vittas/contracts'
import { type Facts, factsOf } from './facts'
import { review } from './review'
import { errorFacts, regressionFacts } from './test-facts'

const DEPLOY: Deploy = {
  id: '0190',
  service: 'orders-api',
  environment: 'default',
  version: 'v2.14.0',
  previousVersion: 'v2.13.4',
  ts: 0,
  source: 'reported',
  commit: 'e91c5d2',
  message: 'feat(orders): show items in order history',
  author: 'korn',
  filesChanged: ['src/orders/orders.repository.ts'],
}
const EVIDENCE: Evidence[] = [
  { id: 'E1', type: 'deployment', deploy: DEPLOY },
  {
    id: 'E2',
    type: 'metric',
    metric: 'p95',
    label: 'GET /orders',
    unit: 'ms',
    before: 118,
    after: 480,
    sampleSize: { before: 341, after: 295 },
  },
  {
    id: 'E3',
    type: 'repeated_query',
    traceId: 't1',
    statement: 'SELECT * FROM order_items WHERE order_id = ?',
    count: 23,
    totalMs: 310,
  },
]
const FACTS = factsOf({
  kind: 'latency_regression',
  title: 'GET /orders slowed from 118 ms to 480 ms',
  evidence: EVIDENCE,
})
const GOOD: Explanation = {
  cause: 'deploy',
  summary: {
    text: 'After deploying `v2.14.0`, GET /orders runs the same query 23 times',
    evidence: ['E1', 'E3'],
  },
  claims: [
    { text: 'The p95 rose from 118 ms to 480 ms', evidence: ['E2'] },
    { text: 'The repeated query takes 310 ms in total', evidence: ['E3'] },
  ],
  nextSteps: [
    {
      text: 'Open `src/orders/orders.repository.ts` and combine them into one query',
      evidence: ['E1', 'E3'],
    },
  ],
  unknowns: ['The evidence does not say whether `order_items` has an index'],
}

test('an explanation that matches the evidence passes unchanged', () => {
  expect(review(GOOD, FACTS)).toEqual({ supported: GOOD, problems: [] })
})

test('a statement that cites evidence that does not exist is dropped and the others stay', () => {
  const claims = [...GOOD.claims, { text: 'The database is full', evidence: ['E9'] }]
  const { supported, problems } = review({ ...GOOD, claims }, FACTS)
  expect(supported?.claims).toEqual(GOOD.claims)
  expect(problems).toEqual([expect.stringContaining('E9')])
})

test('a number from evidence that is not cited fails, because the user must find it where the link goes', () => {
  const claims = [{ text: 'The query repeats 23 times', evidence: ['E2'] }, GOOD.claims[0]!]
  expect(review({ ...GOOD, claims }, FACTS).supported?.claims).toEqual([GOOD.claims[0]!])
})

test('an invented summary gives no explanation, even when the rest is right', () => {
  const summary = { text: 'Redis went down and made it 9.5 s slower', evidence: ['E2'] }
  expect(review({ ...GOOD, summary }, FACTS).supported).toBeNull()
})

/** What stays of a statement when it is a claim that cites these pieces of evidence */
const claimsLeft = (facts: Facts, text: string, evidence: string[]) =>
  review({ ...GOOD, summary: FINE, claims: [FINE, { text, evidence }], nextSteps: [] }, facts).supported!
    .claims.length - 1
const FINE = { text: 'It failed', evidence: ['E1'] }

test.each([
  ['PostgreSQL refused a second row with the same email, 48 times.', ['E1', 'E3']],
  ['The Node.js process answers with an error because nothing catches it.', ['E3']],
  ['It happened in `UsersService.create()` at `src/users/users.service.ts:31`.', ['E1']],
  ['The code that failed is at line 31 of `users.service.ts`, which `v1.1.0` changed.', ['E1', 'E2']],
  ['The `v1.1.0` release, commit `e91c5d2`, touched this file.', ['E1', 'E2']],
  ['The unique constraint on `email` was violated.', ['E1']],
  ['Signing up with Google creates a user whose email already exists, since `v1.1.0`.', ['E1', 'E2']],
  ['The error began 12 minutes after the deploy and 45 of 48 requests failed.', ['E2', 'E3']],
])('a right statement about an error is kept: %s', (text, evidence) => {
  expect(claimsLeft(errorFacts(), text, evidence)).toBe(1)
})

test.each([
  ['The failed share of `GET /orders` went from 0.2% to 16.3%.', ['E3']],
  ['1,204 requests before and 812 after were measured.', ['E3']],
  ['It now waits 3.96 s for `PUT channels.example/rates`, which is 98% of the request.', ['E4']],
])('a right statement about a regression is kept: %s', (text, evidence) => {
  expect(claimsLeft(regressionFacts(), text, evidence)).toBe(1)
})

test('the start of a version is not that version', () => {
  expect(claimsLeft(errorFacts(), 'The deploy of `v1.1` may have brought this.', ['E2'])).toBe(0)
})

test('the reason why a statement failed tells the AI what to change', () => {
  const claims = [GOOD.claims[1]!, { text: 'The p95 fell from 480 ms to 118 ms', evidence: ['E2'] }]
  const { problems } = review({ ...GOOD, claims }, FACTS)
  expect(problems).toEqual([expect.stringContaining('480 ms is not the value before')])
  expect(problems[0]).toContain('it went up, not "fell"')
})
