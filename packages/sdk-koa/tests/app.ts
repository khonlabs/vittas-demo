import { Readable } from 'node:stream'
import { bodyParser } from '@koa/bodyparser'
import Router from '@koa/router'
import { traceService, vitthas } from '@vitthas/koa'
import type Koa from 'koa'
import type { Context, Next } from 'koa'
import mount from 'koa-mount'
import { z } from 'zod'

/** The tests run the same app on every major version */
const { default: Application }: { default: typeof Koa } = await import(process.env.KOA ?? 'koa')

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

async function checkSession(ctx: Context, next: Next) {
  await wait(2)
  if (ctx.get('authorization') !== 'Bearer ok') ctx.throw(401, 'Sign in first')
  await next()
}

/** Works again when the handler has answered */
async function saveUsage(_: Context, next: Next) {
  await next()
  await wait(3)
  orders.label(1)
}

/** Throws the error of the validator, which only the first function of the app turns into an answer */
const validate = (schema: z.ZodType) =>
  function validateBody(ctx: Context, next: Next) {
    schema.parse(ctx.request.body)
    return next()
  }

const app = vitthas(new Application())
app.silent = true

app.use(async function toJson(ctx, next) {
  try {
    await next()
  } catch (error) {
    if (error instanceof z.ZodError) {
      ctx.status = 400
      ctx.body = { error: 'Check the fields' }
    } else if (error instanceof OrderMissing) {
      ctx.status = 404
      ctx.body = { error: error.message }
    } else throw error
  }
})
app.use((ctx, next) => {
  ctx.set('x-app', 'orders')
  return next()
})
app.use(bodyParser({ jsonLimit: 100 }))
app.use((ctx, next) => (ctx.path.startsWith('/private') ? checkSession(ctx, next) : next()))
app.use(async function render(ctx, next) {
  ctx.render = async (view: string, { name }: { name: string }) => {
    await wait(3)
    ctx.body = `${view} ${name}`
  }
  await next()
})

const router = new Router()
router.param('id', async (id, ctx, next) => {
  ctx.state.orderId = Number(id)
  if (id === 'wait') await wait(3)
  await next()
})
router
  .get('/', (ctx) => {
    ctx.body = 'Hello'
  })
  .get('/orders/:id', async function getOrder(ctx) {
    ctx.body = await orders.find(Number(ctx.params.id))
  })
  .post(
    '/orders/:id/pay',
    checkSession,
    saveUsage,
    validate(z.strictObject({ amount: z.number() })),
    async (ctx) => {
      ctx.body = await orders.pay(Number(ctx.params.id))
    },
  )
  .get('/teapot', (ctx) => ctx.throw(418, 'I am a teapot'))
  .get('/view', (ctx) => ctx.render('Hello', { name: 'Ada' }))
  .get('/large', (ctx) => {
    ctx.body = Array.from({ length: 60_000 }, (_, id) => ({ id, name: `order ${id}` }))
  })
  .get('/circle', (ctx) => {
    const circle: { self?: object } = {}
    circle.self = circle
    ctx.body = circle
  })
  .get('/export', (ctx) => {
    ctx.body = Readable.from(['first,', 'second'])
  })
  .get(['/status', '/health'], (ctx) => {
    ctx.body = 'fine'
  })
  .get(/^\/files\/(.+)$/, (ctx) => {
    ctx.body = ctx.captures?.[0]
  })
  .get('/skipped', (_, next) => next())
  .get('/skipped', async (ctx, next) => {
    ctx.body = 'second route'
    await next()
  })
  .get('/private/invoices/:id', (ctx) => {
    ctx.body = 'invoice'
  })

const members = new Router({ prefix: '/tenants/:tenant/members' })
members.use(async function loadTenant(_, next) {
  await wait(2)
  await next()
})
members.get('/:member', (ctx) => {
  ctx.body = ctx.params
})

const comments = new Router()
comments.get('/comments/:comment', (ctx) => {
  ctx.body = ctx.params
})
router.use('/posts/:post', comments.routes())

/** An app of its own, which is hidden behind one function */
const reports = vitthas(new Application())
reports.use(async function getReport(ctx) {
  await wait(2)
  ctx.body = `report ${ctx.path}`
})

app.use(router.routes()).use(router.allowedMethods()).use(members.routes()).use(mount('/reports', reports))

app.listen(Number(process.env.PORT), () => console.log('listening'))
