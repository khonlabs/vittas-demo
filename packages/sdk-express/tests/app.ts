import { traceService, vitthas } from '@vitthas/express'
import type Express from 'express'
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express'
import { z } from 'zod'

/** The tests run the same app on every major version */
const { default: express }: { default: typeof Express } = await import(process.env.EXPRESS ?? 'express')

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

async function checkSession(request: Request, response: Response, next: NextFunction) {
  await wait(2)
  if (request.headers.authorization === 'Bearer ok') next()
  else response.status(401).send('Sign in first')
}

/** Throws the error of the validator, which only the error handler of the app turns into an answer */
const validate = (schema: z.ZodType) =>
  function validateBody(request: Request, _: Response, next: NextFunction) {
    schema.parse(request.body)
    next()
  }

const app = vitthas(express())

app.engine('txt', (_, { name }: { name?: string }, done) => {
  setTimeout(() => done(null, `Hello ${name}`), 3)
})
app.set('views', `${process.cwd()}/tests/views`).set('view engine', 'txt')

app.use(express.json({ limit: 100 }))
app.use((_request, response, next) => {
  response.setHeader('x-app', 'orders')
  next()
})
app.param('id', (request, _response, next, id: string) => {
  Object.assign(request, { orderId: Number(id) })
  if (id === 'wait') setTimeout(next, 3)
  else next()
})

app.get('/', (_, response) => void response.send('Hello'))
app.get('/orders/:id', function getOrder(request, response, next) {
  orders.find(Number(request.params.id)).then((order) => response.json(order), next)
})
app.post(
  '/orders/:id/pay',
  checkSession,
  validate(z.strictObject({ amount: z.number() })),
  async (request, response) => {
    response.json(await orders.pay(Number(request.params.id)))
  },
)
app.get('/teapot', () => {
  throw Object.assign(new Error('I am a teapot'), { status: 418 })
})
app.get('/view', (_, response) => response.render('hello', { name: 'Ada' }))
app.get('/large', (_, response) => {
  response.json(Array.from({ length: 60_000 }, (_unused, id) => ({ id, name: `order ${id}` })))
})
app.get('/export', async (_, response) => {
  response.write('first,')
  await wait(3)
  response.end('second')
})
app.get(['/status', '/health'], (_, response) => void response.send('fine'))
app.get(/^\/files\/(.+)$/, (request, response) => void response.send(request.params[0]))
app.get(
  '/skipped',
  (_request, _response, next) => next('route'),
  (_, response) => void response.send('never'),
)
app.get('/skipped', (_, response) => void response.send('second route'))
/** Express 4 does not see this error */
app.get('/rejected', async () => {
  await wait(1)
  throw new Error('Nobody waits')
})

const members = express.Router({ mergeParams: true })
members.use(function loadTenant(_request, _response, next) {
  setTimeout(next, 2)
})
members.get('/', (request, response) => void response.json(request.params))
members.get('/:member', (request, response) => void response.json(request.params))
app.use('/tenants/:tenant/members', members)

/** An app of its own, with its own error handler */
const reports = express()
reports.get('/daily', () => {
  throw new Error('No sales yet')
})
reports.use(((_error, _request, response, _next) => {
  response.status(503).send('The report failed')
}) satisfies ErrorRequestHandler)
app.use('/reports', reports)

app.use('/private', checkSession)
app.get('/private/invoices/:id', (_, response) => void response.send('invoice'))

app.use(((error, _request, _response, next) => next(error)) satisfies ErrorRequestHandler)
app.use(function toJson(error, _request, response, next) {
  if (response.headersSent) return next(error)
  if (error instanceof z.ZodError) return void response.status(400).json({ error: 'Check the fields' })
  const status = error instanceof OrderMissing ? 404 : ((error as { status?: number }).status ?? 500)
  response.status(status).json({ error: (error as Error).message })
} satisfies ErrorRequestHandler)

app.listen(Number(process.env.PORT), () => console.log('listening'))
