import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { serve } from '@hono/node-server'
import { zValidator } from '@hono/zod-validator'
import { ProxyTracerProvider, trace } from '@opentelemetry/api'
import { traceService, vittas } from '@vittas/hono'
import { type Context, type Handler, Hono, type Next } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { mount } from 'hono/mount'
import { requestId } from 'hono/request-id'
import { RegExpRouter } from 'hono/router/reg-exp-router'
import { streamText } from 'hono/streaming'
import { timeout } from 'hono/timeout'
import { z } from 'zod'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class OrderMissing extends Error {}

const orders = traceService(
  {
    async find(id: number) {
      await wait(3)
      if (id === 404) throw new OrderMissing(`Order ${id} is missing`)
      if (id === 500) throw new Error('The database did not answer')
      return { id }
    },
    async pay(id: number) {
      const response = await fetch(`${process.env.BANK_URL}/charges/tok_9f8e7d6c5b4a?key=secret`)
      return { id, ...((await response.json()) as object) }
    },
    label: (id: number) => `#${id}`,
  },
  'orders',
)

async function checkSession(c: Context, next: Next) {
  await wait(2)
  if (c.req.header('authorization') !== 'Bearer ok') return c.text('Sign in first', 401)
  await next()
}

/** Works again when the handler has answered */
async function saveUsage(_: Context, next: Next) {
  await next()
  await wait(3)
  orders.label(1)
}

const id = zValidator('param', z.object({ id: z.coerce.number() }))

/** Answers its own errors, so Hono hides its handlers behind functions of its own */
const reports = new Hono()
  .onError((_, c) => c.text('The report failed', 503))
  .get('/daily', () => {
    throw new Error('No sales yet')
  })

/** Answers that something still holds on to, such as work that a request has left behind */
const answers: WeakRef<Response>[] = []

setFlagsFromString('--expose-gc')
const collectGarbage = process.versions.bun
  ? () => Bun.gc(true)
  : (runInNewContext('gc') as (options?: object) => void)

const router = new RegExpRouter<[Handler, never]>()
// Wrapping an app twice changes nothing
const app = vittas(vittas(new Hono({ router: router as never })))
// As a library such as Sentry does when the app adds it
const isOwnTelemetryFirst = trace.setGlobalTracerProvider(new ProxyTracerProvider())

app.use(requestId({ generator: () => 'fixed' }))
app.onError(function toJson(error, c) {
  if (error.message === 'Not even onError helps') throw error
  if (error instanceof HTTPException) return error.getResponse()
  if (error instanceof OrderMissing) return c.json({ error: error.message }, 404)
  return c.json({ error: error.message }, 500)
})

app
  .get('/', (c) => c.text('Hello'))
  .get('/orders/:id', id, async function getOrder(c) {
    const order = await orders.find(c.req.valid('param').id)
    return c.json({ ...order, label: orders.label(order.id) })
  })
  .post(
    '/orders/:id/pay',
    bodyLimit({ maxSize: 100 }),
    checkSession,
    saveUsage,
    id,
    zValidator('json', z.object({ amount: z.number() })),
    async (c) => c.json(await orders.pay(c.req.valid('param').id)),
  )
  .get('/forgotten', () => ({ status: 'paid' }) as never)
  .post('/upload', async (c) => c.text(String((await c.req.text()).length)))
  .get('/teapot', () => {
    throw new HTTPException(418, { message: 'I am a teapot' })
  })
  .get('/statements/:year', async (c) => {
    await wait(300)
    return c.text('done')
  })
  .get('/slow', timeout(20), async (c) => {
    await wait(60)
    return c.text('too late')
  })
  .get('/export', (c) =>
    streamText(c, async (stream) => {
      await stream.write('first,')
      await wait(3)
      await stream.write('second')
    }),
  )
  .get('/twice', async (c) => c.text(await (await app.request('/')).text()))
  .all('/auth/*', (c) => c.text(c.req.path))
  .get('/files/*', async function serveFiles(c, next) {
    await next()
    c.res.headers.set('x-files', '1')
  })
  .route('/reports', reports)
  .get('/broken', () => {
    throw new Error('Not even onError helps')
  })
  .post('/import', async (c) => c.json(await c.req.json()))
  .get('/cached/*', async function cache(c, next) {
    if (c.req.query('hit')) return c.text('from the cache')
    await next()
  })
  .get('/cached/:id', (c) => c.text('new'))
  .get('/router', (c) => c.json({ isSame: app.router === (router as never), name: app.router.name }))
  .get('/telemetry', (c) => c.json({ isOwnTelemetryFirst }))
  .get('/kept', (c) => {
    void wait(60_000)
    const answer = c.text('x'.repeat(1_000))
    answers.push(new WeakRef(answer))
    return answer
  })
  .get('/kept/count', async (c) => {
    // What was used in this turn cannot be collected before the next one
    await wait(10)
    collectGarbage()
    return c.text(String(answers.filter((answer) => answer.deref()).length))
  })
  .use('/late/*', async (c, next) => {
    await next()
    c.req.addValidatedData('query', {})
  })

// Answers before the route behind it
app.route(
  '/closed',
  new Hono().all('*', (c) => c.text('Back soon')).get('/:id', (c) => c.text('never')),
)
app.basePath('/api/v1').get('/status', (c) => c.text('fine'))
app.all(
  '/legacy/*',
  mount((request) => new Response(new URL(request.url).pathname)),
)

const port = Number(process.env.PORT)
if (process.versions.bun) {
  Bun.serve({ port, fetch: app.fetch })
  console.log('listening')
} else serve({ port, fetch: app.fetch }, () => console.log('listening'))
