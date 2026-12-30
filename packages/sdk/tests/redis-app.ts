import { createServer } from 'node:http'
import { setRoute, start, startStep, traceCall } from '@vittas/sdk'
import { Redis } from 'ioredis'

start('nestjs')

const url = process.env.REDIS_URL!
/** Each of these writes a command later than the app asks for it */
const clients: Record<string, Redis> = {
  lazy: new Redis(url, { lazyConnect: true }),
  pipelining: new Redis(url, { enableAutoPipelining: true }),
  reconnecting: new Redis(url),
}
const { reconnecting } = clients

createServer(async (request, response) => {
  const [client = '', key = ''] = request.url!.slice(1).split('/')
  setRoute('/:client/:key')
  const redis = clients[client]!
  if (redis === reconnecting && redis.status === 'ready') redis.disconnect(true)
  const read = async () => {
    await redis.get(key)
    await redis.pipeline().get(key).ttl(key).exec()
  }
  await traceCall(startStep({ name: 'read', layer: 'handler', native: 'test' }), read)
  response.end()
}).listen(Number(process.env.PORT), () => console.log('listening'))
