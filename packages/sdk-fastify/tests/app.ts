import { tracingChannel } from 'node:diagnostics_channel'
import { type AddressInfo, createServer } from 'node:net'
import { Readable } from 'node:stream'
import express from '@fastify/express'
import rateLimit from '@fastify/rate-limit'
import view from '@fastify/view'
import websocket from '@fastify/websocket'
import { traceJob, traceService, vittas } from '@vittas/fastify'
import ejs from 'ejs'
import type Fastify from 'fastify'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest, HookHandlerDoneFunction } from 'fastify'
import { Client } from 'pg'

/** The tests can run the same app on another version */
const { default: fastify }: { default: typeof Fastify } = await import(process.env.FASTIFY ?? 'fastify')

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
  },
  'orders',
)

async function checkSession(request: FastifyRequest, reply: FastifyReply) {
  await wait(2)
  if (request.headers.authorization !== 'Bearer ok') return reply.code(401).send('Sign in first')
}

function loadCustomer(_request: FastifyRequest, _reply: FastifyReply, done: HookHandlerDoneFunction) {
  setTimeout(done, 2)
}

const app = vittas(fastify({ bodyLimit: 100, forceCloseConnections: true }))

app.setErrorHandler(function toJson(error, _request, reply) {
  if (error instanceof OrderMissing) return reply.code(404).send({ error: error.message })
  if (error instanceof Error && error.message === 'pass it on') throw error
  return reply.send(error)
})
app.setNotFoundHandler(function nothingHere(_request, reply) {
  void reply.code(404).send({ error: 'Nothing here' })
})
app.addHook('onRequest', (_request, reply, done) => {
  reply.header('x-app', 'orders')
  done()
})
app.addHook('onSend', async function addTiming(_request, reply, payload) {
  reply.header('x-timing', '1')
  return payload
})
app.addHook('onResponse', async function saveUsage() {
  await wait(20)
})

await app.register(view, { engine: { ejs }, root: `${process.cwd()}/tests/views` })
await app.register(rateLimit, { global: false })
await app.register(websocket)

app.get('/', () => 'Hello')
app.get<{ Params: { id: string } }>('/orders/:id', async function getOrder(request) {
  return orders.find(Number(request.params.id))
})
app.post<{ Params: { id: string } }>(
  '/orders/:id/pay',
  {
    onRequest: checkSession,
    preHandler: [loadCustomer],
    schema: {
      body: {
        type: 'object',
        required: ['amount'],
        properties: { amount: { type: 'number' }, note: { type: 'string' } },
      },
    },
  },
  async (request) => orders.pay(Number(request.params.id)),
)
app.get('/teapot', async () => {
  throw Object.assign(new Error('I am a teapot'), { statusCode: 418 })
})
app.get('/passed-on', async () => {
  throw new Error('pass it on')
})
/** Answers with a callback, as in Express. A timer counts from the start of the round of the event loop, so it can fire some ms early. */
app.get('/callback', (_request, reply) => {
  setTimeout(() => reply.send({ done: true }), 10)
})
app.get('/callback-error', (_request, reply) => {
  setTimeout(() => reply.send(new Error('The callback failed')), 1)
})
app.get('/view', (_request, reply) => reply.view('hello.ejs', { name: 'Ada' }))
app.get('/large', async () => Array.from({ length: 60_000 }, (_, id) => ({ id, name: `order ${id}` })))
app.get('/circle', async () => {
  const circle: { self?: object } = {}
  circle.self = circle
  return circle
})
app.get('/export', async (_request, reply) =>
  reply.type('text/plain').send(Readable.from(['first,', 'second'])),
)
app.get('/limited', { config: { rateLimit: { max: 0 } } }, async () => 'never')
app.get('/raw', (_request, reply) => {
  reply.hijack()
  reply.raw.end('raw')
})
app.get('/chat', { websocket: true }, (socket) => {
  socket.on(
    'message',
    traceJob('chat message', async () => {
      await orders.find(1)
      socket.send('received')
    }),
  )
})

app.get(
  '/chat/private',
  { websocket: true, preValidation: async (_request, reply) => reply.code(401).send('Sign in first') },
  () => {},
)

await app.register(async (plugin) => {
  await plugin.register(express)
  plugin.get('/legacy/:id', () => orders.find(500))
})
/** Tools such as Sentry listen for failed handlers, and take their time before Fastify goes on */
tracingChannel('fastify.request.handler').error.subscribe((message) => {
  const { request } = message as { request: FastifyRequest }
  if (request.url !== '/reported') return
  const end = performance.now() + 4
  while (performance.now() < end);
})
app.get('/reported', async function failLoudly() {
  throw new Error('Nobody expected this')
})

/** Libraries for databases return a query like this. It starts when someone waits for it. */
const slowQuery = {
  // eslint-disable-next-line unicorn/no-thenable -- the libraries do this too
  then: (resolve: (value: unknown) => void) => void orders.find(1).then(({ id }) => resolve({ found: id })),
}
app.get('/query', function findFirst() {
  return slowQuery
})
app.get('/inject', async function askItself() {
  const { body } = await app.inject('/orders/7')
  return { inside: body }
})
app.get(
  '/late',
  {
    async onResponse() {
      throw new Error('The usage was not saved')
    },
  },
  (_request, reply) => reply.code(404).send('Nothing here'),
)
app.get('/leave', async function takeTime() {
  await wait(150)
  return 'nobody hears this'
})
/** The body of these is never complete, because the caller leaves */
app.addContentTypeParser('application/x-part', (_request, body, done) => done(null, body))
const readAll = async (body: unknown) => {
  for await (const _ of body as Readable);
}
app.post('/part/upload', async function saveFile(request) {
  await readAll(request.body)
})
app.post('/part/wrapped', async function saveFile(request) {
  await readAll(request.body).catch((cause: unknown) => {
    throw new Error('The upload failed', { cause })
  })
})
app.post('/part/bug', async function saveFile(request) {
  await readAll(request.body).catch(() => {})
  await wait(20)
  throw new Error('The disk is full')
})
/** A port where every connection is reset, as when a database or another service goes down */
const broken = createServer((socket) => socket.once('data', () => socket.resetAndDestroy()))
await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve))
const { port: brokenPort } = broken.address() as AddressInfo
const FAILING: Record<string, () => Promise<unknown>> = {
  database: () => new Client({ host: '127.0.0.1', port: brokenPort }).connect(),
  service: () => fetch(`http://127.0.0.1:${brokenPort}`),
  // This is how axios says that its time limit is over
  slow: () => Promise.reject(Object.assign(new Error('timeout of 10ms exceeded'), { code: 'ECONNABORTED' })),
  // The app gave up a call after a time limit of its own
  limited: async () => AbortSignal.abort().throwIfAborted(),
}
app.post<{ Params: { what: string } }>('/lost/:what', async function saveFile(request) {
  await readAll(request.body).catch(() => {})
  await wait(20)
  await FAILING[request.params.what]!()
})
app.post<{ Params: { what: string } }>('/lost/:what/wrapped', async function saveFile(request) {
  await readAll(request.body).catch(() => {})
  await wait(20)
  await FAILING[request.params.what]!().catch((cause: unknown) => {
    throw new Error('It was not saved', { cause })
  })
})
app.post('/part/callback', function saveFile(request, reply) {
  request.raw.once('close', () => setTimeout(() => reply.send(new Error('The disk is full')), 20))
})
/** Answers a wrong input like an error of its own, and repeats the input as some validators do */
app.post(
  '/quote',
  {
    validatorCompiler: () => (body) => ({ error: new Error(`body cannot be ${JSON.stringify(body)}`) }),
    schema: { body: {} },
    async errorHandler(error, request, reply) {
      if (request.headers['x-wrap']) throw new Error('The input is wrong', { cause: error })
      return reply.code(500).send('Sorry')
    },
  },
  () => 'never',
)
app.route({ method: ['PUT', 'PATCH'], url: '/both', handler: async () => 'changed' })

const members: FastifyPluginAsync = async (plugin) => {
  plugin.addHook('preHandler', async function loadTenant() {
    await wait(2)
  })
  plugin.get('/:member', async (request) => request.params)
}
await app.register(members, { prefix: '/tenants/:tenant/members' })

await app.listen({ port: Number(process.env.PORT) })
console.log('listening')
