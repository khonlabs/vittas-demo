import { createServer } from 'node:http'
import { setError, start, startStep, traceCall } from '@vittas/sdk'
import { connect, OrderService, refundOrder } from './built-orders'

start('nestjs')
const service = new OrderService()
const calls = new Map<string | undefined, () => unknown>([
  ['/create', () => service.create('7')],
  ['/refund', () => refundOrder('7')],
  ['/search', () => service.search('{')],
  ['/log', () => console.error(new Error('Only in the log'))],
  ['/crash', () => void setTimeout(connect, 1)],
])
createServer(async (request, response) => {
  const call = calls.get(request.url)
  if (!call) return void response.writeHead(404).end()
  try {
    await traceCall(startStep({ name: 'call', layer: 'handler', native: 'call' }), call)
  } catch (error) {
    setError(error)
    response.statusCode = 500
  }
  response.end()
}).listen(Number(process.env.PORT), () => console.log('listening'))
