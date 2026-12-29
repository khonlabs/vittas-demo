import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TracedApp } from '@vittas/testing/traced-app'
import { launchNextApp } from './next-app'

const failed = ({ spans }: Awaited<ReturnType<TracedApp['request']>>) =>
  spans.filter((span) => span.failed).map(({ name, exceptions }) => [name, exceptions.length])

const withoutLoading = (outline: string[]) => outline.filter((line) => !/load route|render/.test(line))

/** `next dev` builds what is asked for the first time */
const SLOW = 30_000

describe('a Next.js app in next dev', () => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchNextApp({ mode: 'dev' })
  }, 60_000)
  afterAll(async () => {
    // It has a server in a process of its own, which only it can stop
    await app.stop()
    await app[Symbol.asyncDispose]()
  })

  test(
    'has the same steps as after a build',
    async () => {
      const { outline } = await app.request('/orders/7')
      expect(withoutLoading(outline)).toEqual([
        'request GET /orders/[id]',
        '  middleware proxy',
        '  handler page /orders/[id]',
        '    provider orders.find',
        '    provider generateMetadata /orders/[id]/page',
      ])
    },
    SLOW,
  )

  test(
    'says where in the source an error happened, once',
    async () => {
      const answer = await app.request('/api/orders/broken')
      expect(answer.status).toBe(500)
      expect(failed(answer)).toEqual([
        ['orders.find', 1],
        ['GET /api/orders/[id]', 0],
        ['GET /api/orders/[id]', 0],
      ])
      const { exceptions } = answer.spans.find(({ name, failed }) => failed && name === 'orders.find')!
      expect(exceptions[0]!['exception.stacktrace']).toMatch(/find \(lib\/orders\.ts:10:\d+\)/)
    },
    SLOW,
  )
})

describe('a Next.js app that sends its spans somewhere else too', () => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchNextApp({ env: { OWN_OPENTELEMETRY: 'true' } })
  }, 60_000)
  afterAll(() => app[Symbol.asyncDispose]())

  test('keeps its own spans, and Vittas gets the steps with the errors once', async () => {
    const page = await app.request('/orders/7')
    expect(withoutLoading(page.outline)).toEqual([
      'request GET /orders/[id]',
      '  middleware proxy',
      '  handler page /orders/[id]',
      '    provider orders.find',
      '    provider generateMetadata /orders/[id]/page',
    ])
    expect(app.logs).toContain('own span render route (app) /orders/[id] status=0 events=0')
    const fails = await app.request('/orders/late')
    expect(failed(fails)).toEqual([
      ['page /orders/[id]', 1],
      ['GET /orders/[id]', 0],
    ])
    expect(app.logs).toContain('own span render route (app) /orders/[id] status=2 events=1')
  })
})
