import { createServer } from 'node:http'
import { setError, start, startStep, traceCall } from '@vittas/sdk'
import { connect, OrderService, refundOrder } from './built-orders'

start('nestjs')
const service = new OrderService()

function answer(path: string | undefined): unknown {
  switch (path) {
    case '/create':
      return service.create('7')
    case '/refund':
      return refundOrder('7')
    case '/search':
      return service.search('{')
    case '/log':
      return console.error(new Error('Only in the log'))
    case '/crash':
      return void setTimeout(connect, 1)
    default:
      throw new Error(`Nothing is at ${path}`)
  }
}

createServer(async (request, response) => {
  try {
    await traceCall(startStep({ name: 'call', layer: 'handler', native: 'call' }), () => answer(request.url))
  } catch (error) {
    setError(error)
    response.statusCode = 500
  }
  response.end()
}).listen(Number(process.env.PORT), () => console.log('listening'))
