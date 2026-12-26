import { createServer } from 'node:http'
import { counter, gauge, histogram, setRoute, start, startStep, traceCall } from '@vitthas/sdk'
import { pino } from 'pino'

// Like a real app, whose files make their metrics and loggers while they are imported
const ordersCreated = counter('orders.created', { description: 'Orders that were paid' })
const emailDuration = histogram('email.duration', { unit: 'ms' })
gauge('queue.length', () => 3)
const logger = pino({ name: 'billing', redact: ['card'] })

start('nestjs')

const step = <T>(name: string, work: () => T) =>
  traceCall(startStep({ name, layer: 'provider', native: 'test', notableMs: 60_000 }), work)

const routes: Record<string, () => void> = {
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
  '/metrics': () => {
    ordersCreated.add(2, { plan: 'pro' })
    emailDuration.record(120)
  },
}

createServer((request, response) => {
  setRoute(request.url!)
  routes[request.url!]?.()
  response.end('ok')
}).listen(Number(process.env.PORT), () => console.log('listening'))
