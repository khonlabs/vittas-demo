import type { Deploy, ExplanationEvidence } from '@vittas/contracts'
import { factsOf, type Subject } from './facts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const DEPLOYED_AT = Date.UTC(2026, 9, 1)

const DEPLOY: Deploy = {
  id: '0190',
  service: 'shop-api',
  environment: 'default',
  version: 'v1.1.0',
  previousVersion: 'v1.0.0',
  ts: DEPLOYED_AT,
  source: 'reported',
  commit: 'e91c5d2',
  message: 'feat: sign up with Google',
  author: 'korn',
  filesChanged: ['src/users/users.service.ts'],
}

/** An error that many requests run into. `isSuspect` says whether the evidence has the deploy before it. */
export function errorIssue({
  message = 'Unique constraint failed on the fields: (`email`)',
  file = 'src/users/users.service.ts',
  afterDeployMs = 12 * MINUTE,
  commitMessage = DEPLOY.message,
  logs = [] as string[],
  isSuspect = true,
} = {}): Subject {
  const startedAt = DEPLOYED_AT + afterDeployMs
  const evidence: ExplanationEvidence[] = [
    {
      id: 'E1',
      type: 'exception',
      traceId: 't1',
      fingerprint: 'f1',
      exceptionType: 'DatabaseError',
      message,
      thrownIn: 'UsersService.create',
      count: null,
      stack: [{ fn: 'UsersService.create', file, line: 31, inApp: true }],
    },
    ...(isSuspect
      ? [{ id: 'E2', type: 'deployment' as const, deploy: { ...DEPLOY, message: commitMessage } }]
      : []),
    {
      id: 'E3',
      type: 'occurrences',
      startedAt,
      lastSeen: startedAt + DAY,
      askedAt: startedAt + DAY,
      hours: 24,
      count: 48,
      uncaught: 3,
      requests: { total: 48, failed: 45 },
    },
    {
      id: 'E4',
      type: 'logs',
      lines: logs.map((text) => ({ level: 'error', message: text, beforeMs: 12 })),
    },
  ]
  return { kind: 'error', title: `DatabaseError: ${message}`, evidence }
}
export const errorFacts = (options?: Parameters<typeof errorIssue>[0]) => factsOf(errorIssue(options))

/** A route that got slower and fails more often after a deploy */
export const regressionIssue = (): Subject => ({
  kind: 'latency_regression',
  title: 'GET /orders slowed from 58 ms to 328 ms',
  evidence: [
    { id: 'E1', type: 'deployment', deploy: DEPLOY },
    {
      id: 'E2',
      type: 'metric',
      metric: 'p95',
      label: 'GET /orders',
      unit: 'ms',
      before: 58,
      after: 328,
      sampleSize: { before: 93, after: 97 },
    },
    {
      id: 'E3',
      type: 'metric',
      metric: 'error_rate',
      label: 'GET /orders',
      unit: 'ratio',
      before: 0.002,
      after: 0.163,
      sampleSize: { before: 1204, after: 812 },
    },
    {
      id: 'E4',
      type: 'dependency',
      target: 'PUT channels.example/rates',
      routes: ['GET /orders'],
      typicalMs: 3960,
      share: 0.98,
      usualMs: 278,
      sampleSize: 50,
    },
  ],
})
export const regressionFacts = () => factsOf(regressionIssue())

/** What a claim that cites all evidence, or these pieces of it, is checked against */
export const citing = ({ evidence, ...facts }: ReturnType<typeof factsOf>, ...ids: string[]) => ({
  cited: ids.length > 0 ? evidence.filter(({ id }) => ids.includes(id)) : evidence,
  facts: { ...facts, evidence },
})
