import { tracingChannel } from 'node:diagnostics_channel'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { metrics } from '@opentelemetry/api'
import { counter, gauge, histogram, setRoute, start, startStep, traceCall } from '@vittas/sdk'
import { pino } from 'pino'

// Like a real app, whose files make their metrics and loggers while they are imported
const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => 3)
const logger = pino({ name: 'billing', redact: ['card'] })

start('nestjs')
// Belongs to no request
emailDuration.record(5_000)

/** What mysql2 announces when a pool hands out a connection. The format is the library's contract, not ours. */
function connectMysql(_pool: object) {
  const message = { database: 'shop', serverAddress: 'db', serverPort: 3306 }
  const connect = (done: (error: null, connection: object) => void) => done(null, { _pool })
  tracingChannel('mysql2:pool:connect').traceCallback(connect, 0, message, null, () => {})
}
const mysqlPool = {
  _allConnections: { length: 10 },
  _freeConnections: { length: 2 },
  _connectionQueue: { length: 5 },
}
connectMysql(mysqlPool)
connectMysql(mysqlPool)

const step = <T>(name: string, work: () => T) =>
  traceCall(startStep({ name, layer: 'provider', native: 'test', notableMs: 60_000 }), work)

const routes: Record<string, () => void | Promise<void>> = {
  '/console': () => {
    step('OrdersService.silent', () => {})
    step('OrdersService.create', () => {
      console.log('order %d for \u001B[32m%s\u001B[0m', 42, 'Ada')
      console.error('payment failed', new TypeError('card is undefined'))
      console.warn('')
      console.debug({ password: 'hunter2', plan: 'pro' })
    })
  },
  '/pino': () => {
    logger.debug('not enabled')
    logger.warn({ orderId: 42, card: '4242', cart: { items: 2 } }, 'retrying')
    logger.child({ requestId: 'r1' }).error(new Error('Bank is closed'))
  },
  '/refused': () => {
    const message = 'Failed query: insert into users values ($1)\nparams: ada@example.com'
    logger.error({ reason: `refused: ${message}` }, message)
    console.error('could not sign up:', message)
    logger.error('no mail to ada@example.com')
    logger.info('mail to ada@example.com\nparams: 3')
  },
  '/metrics': () => {
    ordersCreated.add(2, { plan: 'pro' })
    emailDuration.record(120)
  },
  '/odd-metrics': () => {
    // What a database gives, and what people pass without types
    ordersCreated.add(4, { order: 12n } as never)
    const circular: Record<string, unknown> = {}
    circular.itself = circular
    for (const attributes of [
      null,
      { circular },
      Object.freeze({
        get broken() {
          throw new Error('no')
        },
      }),
    ])
      for (const measure of [ordersCreated.add, emailDuration.record]) measure(1, attributes as never)
  },
  '/measured': () => {
    step('EmailsService.silent', () => {})
    step('EmailsService.send', () => {
      for (const elapsed of [10, 900, 30, 20, 40, 50]) emailDuration.record(elapsed)
      ordersCreated.add(1, { plan: 'pro', area: 'th' })
      metrics.getMeter('other-library').createCounter('emails.sent').add(1)
    })
  },
  '/garbage': async () => {
    for (let i = 0; i < 50; i++) Array.from({ length: 20_000 }, (_, n) => ({ n }))
    // V8 may free all of that in one major collection, so ask Node.js for one of each kind. The major one comes first, because
    // a minor one becomes major while V8 is still busy with that. Bun cannot be asked, and does minor ones by itself.
    globalThis.gc?.()
    globalThis.gc?.({ type: 'minor' })
    // Bun is asked once a second
    await sleep(1_100)
  },
}

createServer(async (request, response) => {
  setRoute(request.url!)
  await routes[request.url!]?.()
  response.end('ok')
}).listen(Number(process.env.PORT), () => console.log('listening'))
