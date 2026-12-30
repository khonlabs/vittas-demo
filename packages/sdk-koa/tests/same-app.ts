import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import type Router from '@koa/router'
import { ProxyTracerProvider, trace } from '@opentelemetry/api'
import { vittas } from '@vittas/koa'
import type Koa from 'koa'
import type { Context, Middleware, Next } from 'koa'
import compose from 'koa-compose'
import mount from 'koa-mount'

/** Many small apps in one process. The header `app` says which one answers. `same.test.ts` compares them with and without the SDK. */

const { default: Application }: { default: typeof Koa } = await import(process.env.KOA ?? 'koa')
const { default: AppRouter }: { default: typeof Router } = await import(process.env.ROUTER ?? '@koa/router')

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const unhandled: string[] = []
process.on('unhandledRejection', (error) => void unhandled.push(String(error)))
const warnings: string[] = []
process.on('warning', ({ message }) => void warnings.push(message))

setFlagsFromString('--expose-gc')
const collectGarbage = process.versions.bun
  ? () => Bun.gc(true)
  : (runInNewContext('gc') as (options?: object) => void)

type Listener = (request: IncomingMessage, response: ServerResponse) => unknown

const make = () => {
  const app = vittas(new Application())
  app.silent = true
  return app
}

// As an app does that sets up Sentry right after it has made its app
const first = make()
const isOwnTelemetryFirst = trace.setGlobalTracerProvider(new ProxyTracerProvider())
first.use((ctx) => {
  ctx.body = { isOwnTelemetryFirst }
})

const requireUser: Middleware = async function requireUser(ctx, next) {
  if (ctx.get('deny')) ctx.throw(401)
  await next()
}

/** What callers of `callback()` got */
const outcomes: unknown[] = []

const apps: Record<string, () => { callback(): Listener } | Listener> = {
  telemetry: () => first,

  /** What the app can see of its own functions */
  functions() {
    const app = make()
    const router = new AppRouter()
    const added: Middleware = async function added(_, next) {
      await next()
    }
    const pushed: Middleware = (_, next) => next()
    const handler: Middleware = (ctx) => {
      const { stack } = router.stack[0]!
      ctx.body = {
        keys: Object.keys(app),
        json: JSON.stringify(app),
        includes: [added, pushed].map((fn) => app.middleware.includes(fn)),
        position: app.middleware.indexOf(pushed),
        names: app.middleware.map(({ name, length }) => [name, length, typeof name]),
        source: String(app.middleware[1]),
        hasHandler: (stack as unknown[]).includes(handler),
        handlerNames: stack.map(({ name, length }) => [name, length]),
        context: Object.keys(app.context),
        router: ctx.router === router,
        matched: ctx.matched!.map(({ path }: { path: string }) => path),
        listeners: ['finish', 'close', 'error', 'end'].map((event) => ctx.res.listenerCount(event)),
      }
    }
    router.get('/', handler)
    app.use(added)
    app.middleware.unshift(pushed)
    app.middleware.push(async (_, next) => {
      await next()
    })
    return app.use(router.routes())
  },

  /** The app takes one of its functions off again, and adds one while it runs */
  changes() {
    const app = make()
    const maintenance: Middleware = (ctx) => {
      ctx.body = 'Back soon'
    }
    app.use((ctx, next) => {
      if (ctx.path === '/open') app.middleware.splice(app.middleware.indexOf(maintenance), 1)
      if (ctx.path === '/add')
        app.use((later) => {
          later.body = 'added later'
        })
      return next()
    })
    return app.use(maintenance)
  },

  /** A function in the old style, which only Koa 2 turns into a new one */
  generator() {
    const app = make()
    const old = function* old(this: Context, next: Generator) {
      this.set('x-old', 'before')
      yield next
      this.append('x-old', 'after')
    }
    try {
      app.use(old as never)
    } catch (error) {
      return app.use((ctx) => void (ctx.body = String(error)))
    }
    return app.use(async (ctx) => {
      await wait(2)
      ctx.body = 'new'
    })
  },

  /** An app whose own error handler fails too, which ends the process unless it listens to that */
  'broken listener'() {
    const app = make()
    app.on('error', (_, ctx: Context) => {
      ctx.res.end('no answer from Koa')
      throw new Error('The listener failed')
    })
    return app.use(() => {
      throw new Error('The handler failed')
    })
  },
  unhandled: () => (_, response) => response.end(JSON.stringify(unhandled.splice(0).toSorted())),
  warnings: () => (_, response) => response.end(JSON.stringify(warnings)),

  /** What `koa-onerror` and others do */
  'own onerror'() {
    const app = make()
    app.context.onerror = function (error) {
      if (!error) return
      this.status = 503
      this.res.end(`${error.message} ${this.path}`)
    }
    return app.use((ctx) => {
      if (ctx.path === '/circle') {
        const circle: { self?: object } = {}
        circle.self = circle
        ctx.body = circle
      } else throw new Error('Failed')
    })
  },

  throws() {
    const thrown: Record<string, unknown> = {
      '/undefined': undefined,
      '/null': null,
      '/text': 'text',
      '/object': { status: 404, secret: 'iban' },
      '/headers': Object.assign(new Error('Slow down'), {
        status: 429,
        headers: { 'retry-after': '5' },
        expose: true,
      }),
      '/exposed': Object.assign(new Error('Own words'), { status: 500, expose: true }),
      '/upstream': Object.assign(new Error('Too many tokens'), { status: 999 }),
    }
    return make().use(async (ctx) => {
      if (ctx.path.startsWith('/direct')) return ctx.onerror(new Error('Straight to Koa'))
      if (ctx.path.startsWith('/async')) await wait(1)
      throw thrown[ctx.path.replace('/async', '')]
    })
  },

  /** Every way to use `next()` */
  next() {
    const app = make()
    let shared: Promise<unknown> | undefined
    app.use(async function outer(ctx, next) {
      switch (ctx.path) {
        case '/twice':
          await next()
          return next()
        case '/twice-caught':
          await next()
          await next().catch((error: Error) => (ctx.body = error.message))
          return
        case '/race':
          return Promise.race([next(), wait(5).then(() => (ctx.body = 'too late'))])
        case '/forgotten':
          void next()
          ctx.body = 'did not wait'
          return
        case '/forgotten-caught':
          next().catch(() => {})
          ctx.body = 'did not wait'
          return
        case '/value':
          ctx.body = { value: await next() }
          return
        case '/then': {
          const work = next()
          const isSame = work.then !== undefined && work === (await Promise.resolve({ work })).work
          ctx.body = {
            isPromise: work instanceof Promise,
            isSame,
            type: Object.prototype.toString.call(work),
            value: await work,
          }
          return
        }
        default:
          return next()
      }
    })
    app.use(function inner(ctx) {
      if (ctx.path === '/race') return wait(30)
      if (ctx.path === '/forgotten') return wait(1).then(() => Promise.reject(new Error('Nobody waits')))
      if (ctx.path === '/forgotten-caught') return Promise.reject(new Error('Nobody waits'))
      if (ctx.path === '/shared') return (shared ??= wait(5)).then(() => (ctx.body = 'shared'))
      if (ctx.path === '/lazy') {
        ctx.body = 'lazy'
        // eslint-disable-next-line unicorn/no-thenable -- what this is about
        return { then: (done: (value: string) => void) => done('value') }
      }
      return 'the value'
    })
    return app
  },

  bodies() {
    return make().use(async (ctx) => {
      switch (ctx.path) {
        case '/missing-file':
          ctx.body = createReadStream('/nowhere/at/all')
          return
        case '/broken-stream':
          ctx.body = Readable.from(
            (async function* () {
              yield 'first'
              await wait(5)
              throw new Error('The stream broke')
            })(),
          )
          return
        case '/endless':
          ctx.body = Readable.from(
            (async function* () {
              for (;;) {
                yield 'more'
                await wait(1)
              }
            })(),
          )
          return
        case '/web-stream':
          ctx.body = new Blob(['a blob']).stream()
          return
        case '/response':
          ctx.body = new Response('an answer', { status: 202, headers: { 'x-own': '1' } })
          return
        case '/bigint':
          ctx.body = { id: 1n }
          return
        case '/null':
          ctx.body = null
          return
        case '/buffer':
          ctx.body = Buffer.from('bytes')
          return
        case '/raw':
          ctx.respond = false
          ctx.res.statusCode = 207
          ctx.res.end('raw')
          return
        case '/early':
          ctx.res.end('early')
          await wait(3)
          return
        case '/to-json':
          ctx.body = { toJSON: () => ({ context: ctx.path }) }
          return
      }
    })
  },

  /** What the caller of `callback()` gets, as in a serverless function */
  callback() {
    const app = make().use((ctx) => {
      ctx.body = 'answered'
    })
    const answer = app.callback()
    return (request, response) => {
      const work = answer(request, response)
      void work.then((value: unknown) =>
        outcomes.push([work instanceof Promise, value === undefined ? 'nothing' : typeof value]),
      )
    }
  },
  outcomes: () => (_, response) => response.end(JSON.stringify(outcomes)),

  /** A template library adds `render` to every context, some with a getter */
  views() {
    const app = make()
    const views: string[] = []
    app.context.render = async function (this: Context, view: string) {
      await wait(2)
      this.body = `${view} for ${this.path}`
      return view
    }
    const { render } = app.context
    app.use(async function show(ctx) {
      views.push(await ctx.render('page'))
      ctx.set('x-views', String(views.length > 0 && app.context.render === render))
    })
    return app
  },

  /** Functions with fields of their own, frozen ones, and the same one more than once */
  odd() {
    const app = make()
    let calls = 0
    const counted = Object.assign(
      function counted(this: unknown, ctx: Context, next: Next) {
        calls++
        ctx.set('x-this', String(this === undefined))
        return next()
      },
      { options: { a: 1 } },
    )
    class Orders {
      #name = 'orders'
      list = (ctx: Context) => {
        ctx.body = [this.#name, calls % 2, counted.options.a]
      }
    }
    return app
      .use(counted)
      .use(Object.freeze((_: Context, next: Next) => next()))
      .use(counted)
      .use(new Orders().list)
  },

  /** Routers in every place that they can be in */
  routers() {
    const app = make()
    const orders = new AppRouter({ prefix: '/orders' })
    orders.use(async function guardOrders(ctx, next) {
      if (ctx.get('deny')) ctx.throw(403)
      await next()
    })
    orders.param('id', (id, ctx, next) => {
      ctx.set('x-param', String(id))
      return next()
    })
    orders.get('/new', (ctx) => void (ctx.body = 'a new one'))
    orders.get('/:id', async function getOrder(ctx) {
      await wait(1)
      ctx.body = ctx.params
    })
    orders.get('/:id/lines', function listLines(ctx) {
      ctx.body = [ctx.params, ctx.router === orders]
    })
    const inner = new AppRouter()
    inner.get('/:user', function getUser(ctx) {
      ctx.body = [ctx.params, ctx.mountPath]
    })
    inner.get('/', (ctx) => void (ctx.body = 'all users'))
    const joined = new AppRouter()
    joined.get('/joined/:id', function getJoined(ctx) {
      ctx.body = ctx.params
    })
    const exclusive = new AppRouter({ exclusive: true, prefix: '/exclusive' })
    exclusive.get('/:id', (ctx) => void (ctx.body = 'any'))
    exclusive.get('/special', function special(ctx) {
      ctx.body = 'special'
    })
    const nested = new Application()
    nested.use(mount('/v1', inner.routes()))
    return app
      .use(orders.routes())
      .use(orders.allowedMethods())
      .use(mount('/users', inner.routes()))
      .use(mount('/api', nested))
      .use(compose([async (_, next) => next(), joined.routes()]))
      .use(exclusive.routes())
  },

  /** Only the app inside is wrapped */
  inside() {
    const inside = make().use(async function getReport(ctx) {
      await wait(2)
      ctx.body = 'report'
    })
    return new Application().use(mount('/reports', inside))
  },
  twice() {
    const app = vittas(make())
    const router = new AppRouter()
    router.get('/twice/:id', async function once(ctx) {
      await wait(2)
      ctx.body = ctx.params
    })
    return app
      .use(async function around(_, next) {
        await wait(2)
        await next()
      })
      .use(router.routes())
  },

  /** A request that leaves work behind */
  kept() {
    const contexts: WeakRef<Context>[] = []
    return make()
      .use(async function around(_, next) {
        await next()
      })
      .use(async function keep(ctx) {
        if (ctx.path === '/count') {
          await wait(20)
          collectGarbage()
          ctx.body = String(contexts.filter((kept) => kept.deref()).length)
          return
        }
        contexts.push(new WeakRef(ctx))
        setTimeout(() => {}, 60_000)
        ctx.body = 'x'.repeat(1_000)
      })
  },

  /** The app works on its list of functions, and freezes it */
  lists() {
    const app = make()
    const maintenance: Middleware = (ctx) => void (ctx.body = 'Back soon')
    app.use(maintenance).use((ctx) => {
      ctx.body = { place, isThere: app.middleware.some((fn) => fn === maintenance) }
    })
    const place = app.middleware.findIndex((fn) => fn.name === 'maintenance' && fn === maintenance)
    app.middleware.splice(place, 1)
    Object.freeze(app.middleware)
    return app
  },

  /** A guard that asks the router who answers */
  'public routes'() {
    const router = new AppRouter()
    const open = new Set<unknown>()
    const login: Middleware = (ctx) => void (ctx.body = 'login')
    open.add(login)
    router.use((ctx, next) => {
      const isOpen = ctx.matched!.some(({ stack }: { stack: unknown[] }) => stack.some((fn) => open.has(fn)))
      return isOpen ? next() : ctx.throw(401)
    })
    router.get('/login', login).get('/orders', login.bind(null))
    for (const { stack } of router.stack) Object.freeze(stack)
    return make().use(router.routes())
  },

  /** Everything that an app can do with its error handler, its context and its way to run functions */
  'own ways'() {
    type Run = (ctx: Context, next?: Next) => Promise<unknown>
    // The types of Koa leave this method out
    interface Handling extends Koa {
      handleRequest(ctx: Context, run: Run): unknown
    }
    const Base = Application as unknown as new () => Handling
    class OwnApp extends Base {
      override handleRequest(ctx: Context, run: Run) {
        const last = async () => void (ctx.body ??= `nothing at ${ctx.path}`)
        return super.handleRequest(ctx, (context) => {
          const work = run(context, last)
          ctx.set('x-promise', String(work instanceof Promise))
          return work
        })
      }
    }
    const app = vittas(new OwnApp())
    app.silent = true
    const { onerror } = app.context
    app.context.onerror = function (error) {
      if (error) this.set('x-seen', error.message)
      return onerror.call(this, error)
    }
    Object.defineProperty(app.context, 'render', {
      get(this: Context) {
        const theme = String(this.state.theme)
        return (view: string) => void (this.body = [theme, view])
      },
    })
    const router = new AppRouter()
    router.get('/fields', (ctx) => {
      const child = Object.create(ctx) as Context
      const seen = [{ ...ctx }, child, new Proxy(ctx, {})].map((each) => each.router === router)
      const fields: { router?: unknown } = ctx
      const keys = Object.keys(ctx).filter((key) => key === 'router' || key === 'mountPath')
      delete fields.router
      const deleted = typeof fields.router
      fields.router = null
      ctx.body = { seen, keys, deleted, empty: fields.router }
    })
    router.get('/direct', async (ctx) => {
      const [first] = router.stack
      await (first!.stack[0] as unknown as (ctx: Context) => unknown)(ctx)
    })
    const strange = Object.assign((_: Context, next: Next) => next(), {
      param: Object.assign(Object.create(null) as object, { id: 'uuid' }),
    })
    router.get('/strange', strange, (ctx) => void (ctx.body = 'fine'))
    const strict = new Proxy((_: Context, next: Next) => next(), {
      get(fn, key) {
        if (key in fn || typeof key === 'symbol' || key === '_name') return Reflect.get(fn, key) as unknown
        throw new Error(`No ${key} here`)
      },
    })
    return app
      .use(strict)
      .use((ctx, next) => {
        ctx.state.theme = 'dark'
        if (ctx.path === '/view') return ctx.render('page')
        if (ctx.path === '/fails') ctx.throw(418, 'A teapot')
        return next()
      })
      .use(router.routes())
      .use((_, next) => next())
  },

  /** A way to join functions whose `next` takes a value and has fields. The option is there since Koa 2.16. */
  'own compose'() {
    type Run = (ctx: Context, next?: object) => unknown
    const join = (functions: Run[]) => async (ctx: Context) => {
      const go = (index: number, value?: unknown): unknown =>
        functions[index]?.(
          ctx,
          Object.assign((given: unknown) => go(index + 1, given), { value }),
        )
      await go(0)
      const [first] = functions
      await first!(ctx)
    }
    const app = vittas(new Application({ compose: join } as object))
    return app
      .use((ctx, next?: Next) => {
        if (next) return (next as (given: string) => unknown)('given')
        ctx.append('x-alone', 'yes')
      })
      .use((ctx, next) => void (ctx.body = [(next as { value?: string }).value, next.length]))
  },

  /** An app with a guard inside another app, whose router matches everything */
  /** With a function in front that answers every error, Koa itself sees none */
  'answers errors'() {
    const app = make()
    app.use(async function answerErrors(ctx, next) {
      try {
        await next()
      } catch (error) {
        ctx.status = 500
        ctx.body = String(error)
      }
    })
    const router = new AppRouter()
    router.get('/twice', async function twice(_, next) {
      await next()
      await next()
    })
    router.get('/fails', function fails() {
      throw new Error('No order')
    })
    return app.use(router.routes())
  },

  /** What the OpenTelemetry of the app and Sentry do with Koa: a function without a name in place of each one */
  instrumented() {
    const wrap =
      (fn: Middleware): Middleware =>
      (ctx, next) =>
        fn(ctx, next) as unknown
    class Instrumented extends Application {}
    Instrumented.prototype.use = function (this: Koa, fn: Middleware & { router?: Router }) {
      for (const layer of fn.router?.stack ?? [])
        Reflect.set(layer, 'stack', (layer.stack as never[]).map(wrap))
      return Application.prototype.use.call(this, (fn.router ? fn : wrap(fn)) as never)
    } as never
    const app = vittas(new Instrumented())
    const router = new AppRouter()
    router.get('/orders', async function listOrders(ctx) {
      ctx.body = 'orders'
    })
    return app.use(requireUser).use(router.routes())
  },

  'another list'() {
    const app = make()
      .use(function removed(ctx) {
        ctx.body = 'removed'
      })
      .use(async function around(_, next) {
        await next()
      })
      .use(function answer(ctx) {
        ctx.body = 'answer'
      })
    app.middleware = app.middleware.filter(({ name }) => name !== 'removed')
    return app
  },

  /** What `koa-convert` returns, and what tools for validation do */
  'made functions'() {
    const router = new AppRouter()
    router.get('/converted', function converted(ctx) {
      ctx.body = 'converted'
    })
    router.get(
      '/checked',
      async function validateOrder(_, next) {
        await next()
      },
      (ctx) => {
        ctx.body = 'checked'
      },
    )
    return make().use(router.routes())
  },

  mounted() {
    const orders = new AppRouter()
    orders.get('/orders/:id', async function getOrder(ctx) {
      ctx.body = ctx.params
    })
    const api = make().use(requireUser).use(orders.routes())
    const web = new AppRouter()
    web.get('/:section/:kind/:page', (ctx) => void (ctx.body = 'page'))
    return make().use(mount('/api', api)).use(web.routes())
  },
  'guard in front'() {
    const orders = new AppRouter()
    orders.get('/orders/:id', (ctx) => void (ctx.body = ctx.params))
    return make().use(requireUser).use(mount('/api', orders.routes()))
  },
  joined() {
    const orders = new AppRouter()
    orders.get('/orders/:id', async function getOrder(ctx) {
      ctx.body = ctx.params
    })
    return make().use(compose([requireUser, orders.routes()]))
  },

  /** The app takes the language off the path */
  languages() {
    const users = new AppRouter()
    users.get('/:id', (ctx) => void (ctx.body = ['user', ctx.params, ctx.path]))
    return make()
      .use((ctx, next) => {
        ctx.path = ctx.path.replace(/^\/en\//, '/')
        return next()
      })
      .use(mount('/users', users.routes()))
  },

  /** A handler that goes on after its answer, and routes that are replaced while the app runs */
  'goes on'() {
    const orders = new AppRouter()
    orders.get('/orders/:id', async function getOrder(ctx, next) {
      ctx.body = ctx.params
      await next()
    })
    const rest = new AppRouter()
    const addRest = (name: string) =>
      rest.get(/.*/, { [name]: (ctx: Context, next: Next) => (ctx.body ? next() : (ctx.body = name)) }[name]!)
    addRest('first')
    return make()
      .use((ctx, next) => {
        if (ctx.path === '/replace') {
          rest.stack.length = 0
          addRest('second')
        }
        return next()
      })
      .use(orders.routes())
      .use(rest.routes())
  },
  'most specific'() {
    const orders = new AppRouter({ exclusive: 'specificity' } as object)
    orders.use(requireUser)
    orders.get('/orders/new', (ctx) => void (ctx.body = 'new'))
    orders.get('/orders/:id', (ctx) => void (ctx.body = ctx.params))
    return make().use(orders.routes())
  },

  /** The function behind fails with an error that nobody answers with */
  'tries again'() {
    return make()
      .use(async function retry(_, next) {
        try {
          await next()
        } catch {
          await next()
        }
      })
      .use(async function find(ctx) {
        ctx.throw(404, 'No order')
      })
  },

  /** Handlers that stop when the caller has left */
  leaves() {
    const app = make()
    return app.use(async function work(ctx) {
      ctx.res.writeHead(200)
      ctx.res.write('started')
      if (ctx.path === '/pipeline') {
        ctx.respond = false
        const endless = async function* () {
          for (;;) {
            yield 'more'
            await wait(1)
          }
        }
        return pipeline(endless, ctx.res)
      }
      await once(ctx.res, 'close')
      if (ctx.path === '/aborted') AbortSignal.abort().throwIfAborted()
      throw new Error('The database is gone')
    })
  },

  /** The app listens to many things itself, and Node.js warns at the eleventh listener */
  'many listeners': () =>
    make().use((ctx) => {
      for (let count = 0; count < 9; count++) ctx.res.on('close', () => {})
      ctx.body = 'listens'
    }),
}
const listeners = new Map<string, Listener>()
for (const [name, build] of Object.entries(apps)) {
  const app = build()
  listeners.set(name, typeof app === 'function' ? app : app.callback())
}

const server = createServer((request, response) => {
  const listener = listeners.get(String(request.headers.app))
  if (typeof listener === 'function') listener(request, response)
  else response.writeHead(404).end('No such app')
})
server.listen(Number(process.env.PORT), () => console.log('listening'))
