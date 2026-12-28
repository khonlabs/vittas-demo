import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { always, freePort, launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each(['bun', 'node'] as const)('NestJS app that offers and calls gRPC, on %s', (runtime) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/grpc-app.ts`, {
      runtime,
      env: { GRPC_PORT: await freePort(), PROTO_PATH: `${import.meta.dir}/stock.proto` },
    })
  })
  afterAll(() => app[Symbol.asyncDispose]())

  test.concurrent('a call continues the trace in the service that answers it', async () => {
    const { body, outline } = await app.request('/one')
    expect(JSON.parse(body)).toEqual({ count: 1 })
    expect(always(outline)).toEqual([
      'request GET /one',
      '  handler CallerController.one',
      '    external send stock.Stock/Reserve',
      '      job Stock/Reserve',
      '        handler StockController.reserve',
      '          provider StockService.save',
    ])
  })

  test.concurrent.each([
    ['count', 'Count', 'count', [{ count: 2 }], ['          provider StockService.save']],
    [
      'track',
      'Track',
      'track',
      [{ count: 1 }, { count: 2 }],
      ['          provider StockService.save', '          provider StockService.save'],
    ],
    ['countByHand', 'CountByHand', 'countByHand', [{ count: 2 }], ['        provider StockService.save']],
    [
      'trackByHand',
      'TrackByHand',
      'trackByHand',
      [{ count: 1 }, { count: 2 }],
      ['        provider StockService.save', '        provider StockService.save'],
    ],
  ])(
    'the work for every message of a stream is in the trace of its call: %s',
    async (method, rpc, handler, answer, work) => {
      const { body, outline, spans } = await app.request(`/many/${method}/2`)
      expect(JSON.parse(body)).toEqual(answer)
      expect(always(outline).slice(2)).toEqual([
        `    external send stock.Stock/${rpc}`,
        `      job Stock/${rpc}`,
        `        handler StockController.${handler}`,
        ...work,
      ])
      expect(spans.find((span) => span.layer === 'job')!.durationMs).toBeGreaterThan(2)
    },
  )

  test.concurrent('a call fails when its handler answers with an error that nobody expected', async () => {
    const { status, spans } = await app.request('/many/countByHand/3')
    expect(status).toBe(500)
    expect(spans.find((span) => span.layer === 'job')!.failed).toBe(true)
  })
})
