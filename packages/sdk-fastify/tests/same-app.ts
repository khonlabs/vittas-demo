import { AsyncLocalStorage } from 'node:async_hooks'
import { Readable } from 'node:stream'
import { trace } from '@opentelemetry/api'
import { TracerProvider } from '@opentelemetry/sdk-trace'
import { vittas } from '@vittas/fastify'
import type Fastify from 'fastify'
import type {
  FastifyInstance,
  FastifyReply,
  onRequestAsyncHookHandler,
  preHandlerAsyncHookHandler,
  RouteHandlerMethod,
  RouteOptions,
} from 'fastify'

/** The tests can run the same app on another version */
const { default: fastify }: { default: typeof Fastify } = await import(process.env.FASTIFY ?? 'fastify')

/** Each case answers at its own path, with and without the SDK. What an app can notice belongs in its answer. */
type Case = (plugin: FastifyInstance, path: string) => unknown

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Answers in place of what Fastify could not send */
function sendOr(reply: FastifyReply, payload: unknown) {
  try {
    void reply.send(payload)
  } catch (error) {
    void reply
      .code(500)
      .type('text/plain')
      .send(`caught ${messageOf(error)}`)
  }
}

/** A query of an ORM starts when someone waits for it, and is no Promise */
const query = <T>(run: () => T) => ({
  // eslint-disable-next-line unicorn/no-thenable -- the libraries do this too
  then: (resolve: (value: T) => void, reject: (error: unknown) => void) => {
    setTimeout(() => {
      try {
        resolve(run())
      } catch (error) {
        reject(error)
      }
    }, 1)
  },
})

const fail = (error: unknown) => {
  throw error
}

const storage = new AsyncLocalStorage<{ user: string }>()
const roles = new WeakMap<object, string>()
const withRole = <F extends RouteHandlerMethod>(role: string, handler: F) => {
  roles.set(handler, role)
  return handler
}

const CASES: Record<string, Case> = {
  'an answer that Fastify refuses reaches the catch of the handler': (app, path) =>
    app.get(path, (_, reply) => sendOr(reply.type('text/plain'), { not: 'a text' })),
  'an answer that Fastify refuses reaches the catch of a callback': (app, path) =>
    app.get(
      path,
      (_, reply) => void setTimeout(() => sendOr(reply.type('text/plain'), { not: 'a text' }), 1),
    ),
  'a header that Node.js refuses reaches the catch of the handler': (app, path) =>
    app.get(path, (_, reply) => {
      try {
        void reply.header('x-name', 'line\nbreak').send('text')
      } catch (error) {
        void reply
          .removeHeader('x-name')
          .code(500)
          .send(`caught ${(error as { code: string }).code}`)
      }
    }),
  'an answer that Fastify refuses in an async handler': (app, path) =>
    app.get(path, async (_, reply) => reply.type('text/plain').send({ not: 'a text' })),
  'a serializer that throws': (app, path) =>
    app.get(path, async (_, reply) => {
      void reply.serializer(() => fail(new Error('no serializer')))
      return { some: 'object' }
    }),
  'a handler that is a query': (app, path) => app.get(path, () => query(() => ({ rows: 1 }))),
  'a handler that is a query that fails': (app, path) =>
    app.get(path, () => query(() => fail(new Error('no table')))),
  'a promise that the handler shares': (app, path) => {
    const loading = Promise.resolve({ loaded: true })
    let same = false
    app.addHook('onSend', async (_, reply) => void reply.header('x-same', String(same)))
    const load = () => loading
    app.get(path, () => {
      const result = load()
      same = result === loading
      return result
    })
  },
  'a handler that returns the reply': (app, path) =>
    app.get(path, async (_, reply) => {
      setTimeout(() => void reply.send('later'), 1)
      return reply
    }),
  'a handler that is not async and returns the reply': (app, path) =>
    app.get(path, (_, reply) => {
      setTimeout(() => void reply.send('later'), 1)
      return reply
    }),
  'a handler that answers twice': (app, path) =>
    app.get(path, async (_, reply) => {
      void reply.send('first')
      return 'second'
    }),
  'a handler that fails after its answer': (app, path) =>
    app.get(path, async (_, reply) => {
      void reply.send('first')
      throw new Error('too late')
    }),
  ...Object.fromEntries(
    Object.entries({
      undefined,
      null: null,
      text: 'no',
      object: { statusCode: 418, message: 'tea' },
    }).flatMap(([name, thrown]): [string, Case][] => [
      [`a handler that throws ${name}`, (app, path) => app.get(path, () => fail(thrown))],
      [`an async handler that throws ${name}`, (app, path) => app.get(path, async () => fail(thrown))],
      [
        `an async hook that throws ${name}`,
        (app, path) => app.get(path, { preHandler: async () => fail(thrown) }, () => 'never'),
      ],
      [
        `a hook that calls back with ${name}`,
        (app, path) => app.get(path, { onRequest: (_, __, done) => done(thrown as never) }, () => 'passed'),
      ],
    ]),
  ),
  'an error that cannot be changed': (app, path) =>
    app.get(path, async () => fail(Object.freeze(new Error('frozen')))),
  'the error of a hook that runs before the answer is sent': (app, path) =>
    app.get(path, { onSend: async () => fail(new Error('no send')) }, () => 'never'),
  'the error of a hook that runs before the answer is written': (app, path) =>
    app.get(path, { preSerialization: async () => fail(new Error('no write')) }, () => ({})),
  'an error handler that fails': (app, path) => {
    app.setErrorHandler(async () => fail(new Error('worse')))
    app.get(path, () => fail(new Error('bad')))
  },
  'error handlers inside each other': (app, path) => {
    app.setErrorHandler((error) => fail(new Error(`outer ${messageOf(error)}`)))
    void app.register(async (inner) => {
      inner.setErrorHandler((error) => fail(new Error(`inner ${messageOf(error)}`)))
      inner.get(path, { errorHandler: (error) => fail(new Error(`route ${messageOf(error)}`)) }, () =>
        fail(new Error('bad')),
      )
    })
  },
  'an error handler that returns its answer': (app, path) => {
    app.setErrorHandler(async (error) => ({ handled: messageOf(error) }))
    app.get(path, () => fail(new Error('bad')))
  },
  'hooks that see an error': (app, path) => {
    app.addHook('onError', async (_, reply, error) => void reply.header('x-error', messageOf(error)))
    app.get(path, () => fail(new Error('bad')))
  },
  'hooks that replace the answer': (app, path) => {
    app.addHook('preSerialization', (_, __, payload, done) => done(null, { inside: payload }))
    app.addHook('onSend', async (_, __, payload) => `${payload as string} and more`)
    app.addHook('onSend', (_, reply, payload, done) => {
      void reply.removeHeader('content-length')
      done(null, Readable.from([payload as string]))
    })
    app.get(path, () => ({ first: true }))
  },
  'hooks that replace the body': (app, path) => {
    app.addHook('preParsing', async () => Readable.from(['{"n":2}']) as never)
    app.post(path, (request) => request.body)
    app.get(
      path,
      async () => (await app.inject({ method: 'POST', url: encodeURI(path), payload: { n: 1 } })).body,
    )
  },
  'a hook that calls back twice': (app, path) =>
    app.get(
      path,
      {
        onRequest(_, __, done) {
          done()
          done()
        },
      },
      (_, reply) => {
        if (!reply.sent) void reply.send('answered')
      },
    ),
  'a hook that answers and never goes on': (app, path) =>
    app.get(path, { onRequest: (_, reply) => void reply.code(401).send('no') }, () => 'never'),
  'an async hook that returns the reply': (app, path) =>
    app.get(path, { preHandler: async (_, reply) => reply.code(403).send('no') }, () => 'never'),
  'the async storage of a hook that calls back': (app, path) =>
    app.get(path, { onRequest: (_, __, done) => storage.run({ user: 'ada' }, done) }, async () => {
      await wait(1)
      return storage.getStore() ?? 'lost'
    }),
  'the async storage that a hook enters': (app, path) =>
    app.get(
      path,
      {
        onRequest(_, __, done) {
          storage.enterWith({ user: 'ada' })
          done()
        },
      },
      async () => storage.getStore() ?? 'lost',
    ),
  'what the app knows about a handler': (app, path) => {
    const seen: unknown[] = []
    app.addHook('onRoute', ({ handler }) => void seen.push(roles.get(handler)))
    app.get(
      path,
      withRole('admin', () => seen),
    )
  },
  'how a handler looks to a plugin': (app, path) => {
    const seen: unknown[] = []
    app.addHook('onRoute', ({ handler, onRequest }) => {
      for (const fn of [handler, onRequest as RouteHandlerMethod])
        seen.push([fn.name, fn.length, String(fn).length, fn.constructor.name])
    })
    app.get(path, { onRequest: async function check(_request) {} }, function show(_request, _reply) {
      return seen
    })
  },
  'a guard that is added to the list of a route later': (app, path) => {
    const guards: preHandlerAsyncHookHandler[] = [async () => {}]
    app.get(path, { preHandler: guards }, () => 'open')
    guards.push(async (_, reply) => reply.code(401).send('guarded'))
  },
  'a plugin that keeps the options of a route': (app, path) => {
    const kept: RouteOptions[] = []
    const check: preHandlerAsyncHookHandler = async (_, reply) => void reply.header('x-checked', 'yes')
    app.addHook('onRoute', (options) => void kept.push(options))
    app.get(
      path,
      { preHandler: check },
      withRole('admin', async function (this: FastifyInstance, request, reply) {
        const [{ handler, preHandler }] = kept as [RouteOptions]
        await (preHandler as preHandlerAsyncHookHandler).call(this, request, reply)
        return [roles.get(handler), preHandler === check, reply.getHeader('x-checked')]
      }),
    )
  },
  'a plugin that puts its own handler around one': (app, path) => {
    app.addHook('onRoute', (options) => {
      const { handler } = options
      options.handler = async function (request, reply) {
        return { around: await handler.call(this, request, reply) }
      }
    })
    app.get(path, async () => 'inside')
  },
  'a plugin that adds hooks to a route': (app, path) => {
    app.addHook('onRoute', (options) => {
      options.onSend = [async (_, __, payload) => `${String(payload)} and more`]
    })
    app.get(path, () => 'some')
  },
  'an object that does not say what is in it': (app, path) =>
    app.get(
      path,
      () =>
        new Proxy(
          { a: 1 },
          {
            has() {
              throw new Error('has')
            },
          },
        ),
    ),
  'options for unknown routes that change later': (app, path) => {
    void app.register(
      async (plugin) => {
        const options: { onRequest?: onRequestAsyncHookHandler } = {}
        plugin.setNotFoundHandler(options as object, () => 'nothing here')
        options.onRequest = async (_, reply) => reply.code(401).send('guarded')
      },
      { prefix: '/later' },
    )
    app.get(path, async () => (await app.inject(encodeURI(`${app.prefix}/later/unknown`))).body)
  },
  'the hooks that belong to a route': (app, path) => {
    const hooks = Object.freeze([async () => {}])
    app.get(path, { preHandler: hooks as never }, () => hooks.length)
  },
  'a handler with this': (app, path) =>
    app.decorate('color', 'red').get(path, function (this: FastifyInstance & { color?: string }) {
      return this.color
    }),
  'a decorator that is called view': (app, path) => {
    app.decorateReply('view' as never, ((id: number) => ({ view: id })) as never)
    app.get(path, (_, reply) => {
      const { view } = reply as unknown as { view: (id: number) => object }
      return view(5)
    })
  },
  'a request inside a request': (app, path) => {
    app.get(`${path}/inside`, () => 'inside')
    app.get(path, async () => {
      const { statusCode, body, headers } = await app.inject(encodeURI(`${path}/inside`))
      return { statusCode, body, type: headers['content-type'] }
    })
  },
  'a route that says it was not found': (app, path) => app.get(path, (_, reply) => reply.callNotFound()),
  'a stream that fails at once': (app, path) =>
    app.get(path, (_, reply) =>
      reply.send(
        new Readable({
          read() {
            this.destroy(new Error('no file'))
          },
        }),
      ),
    ),
  'a web stream': (app, path) => app.get(path, () => new Blob(['web']).stream()),
  'a web response': (app, path) =>
    app.get(path, async () => new Response('made', { status: 201, headers: { 'x-made': 'yes' } })),
  'an answer that Node.js sends': (app, path) =>
    app.get(path, (_, reply) => {
      void reply.hijack()
      reply.raw.writeHead(202).end('raw')
    }),
  'an answer with a trailer': (app, path) =>
    app.get(path, async (_, reply) => {
      reply.trailer('x-sum', async () => 'five')
      return 'text'
    }),
  'an answer without a body': (app, path) => app.get(path, (_, reply) => reply.code(204).send()),
  'a redirect': (app, path) => app.get(path, (_, reply) => reply.redirect('/elsewhere')),
  'a buffer': (app, path) => app.get(path, async () => Buffer.from('bytes')),
  'a handler that takes too long': (app, path) =>
    app.get(path, { handlerTimeout: 20 } as object, async () => {
      await wait(60)
      return 'too late'
    }),
}

const app = vittas(fastify())
/** OpenTelemetry has one place for the whole process, and the first to take it stays */
const isOwnProvider = trace.setGlobalTracerProvider(new TracerProvider())
/** What reached nobody, which would end an app that does not listen for it */
const escaped: string[] = []
process.on('uncaughtException', (error) => escaped.push(messageOf(error)))
process.on('unhandledRejection', (error) => escaped.push(messageOf(error)))

for (const [name, add] of Object.entries(CASES))
  await app.register(async (plugin) => void add(plugin, `/cases/${name}`))

const wrong = 'not a function' as never

/** Fastify says itself what is wrong with these. Some of it only when the app starts. */
const MISTAKES: Record<string, (app: FastifyInstance) => unknown> = {
  'a hook that is no function': (app) => app.addHook('onRequest', wrong),
  'no hook': (app) => app.addHook('onRequest', undefined as never),
  'a hook for routes that is no function': (app) => app.addHook('onRoute', wrong),
  'a hook that does not exist': (app) => app.addHook('onNothing' as never, () => {}),
  'an async hook with a callback': (app) =>
    app.addHook('onRequest', (async (_: unknown, __: unknown, ___: unknown) => {}) as never),
  'an error handler that is no function': (app) => app.setErrorHandler(wrong),
  'a route without a handler': (app) => app.route({ method: 'GET', url: '/' } as never),
  'a hook of a route that is no function': (app) => app.get('/', { onRequest: wrong }, () => 'never'),
  'an error handler of a route that is no function': (app) =>
    app.get('/', { errorHandler: wrong }, () => 'never'),
  'a handler for unknown routes that is no function': (app) => app.setNotFoundHandler({}, wrong),
  'two handlers for unknown routes': (app) =>
    app.setNotFoundHandler(() => 'one').setNotFoundHandler(() => 'two'),
  'a decorator that is there already': (app) =>
    app.decorateReply('view' as never, (() => 1) as never).decorateReply('view' as never, (() => 2) as never),
  'a plugin that fails': (app) => app.register(async () => fail(new Error('no plugin'))),
  'options that cannot be changed': (app) =>
    app.setNotFoundHandler(Object.freeze({ onRequest: async () => {} }) as never, () => 'nothing'),
}

async function answerTo(make: (app: FastifyInstance) => unknown) {
  const app = vittas(fastify())
  try {
    make(app)
    await app.ready()
    return 'accepted'
  } catch (error) {
    return messageOf(error)
  }
}
const mistakes: Record<string, string> = {}
for (const [name, make] of Object.entries(MISTAKES)) mistakes[name] = await answerTo(make)

app.get('/cases/an app that sets up OpenTelemetry after the SDK', () => ({ isOwnProvider }))
app.get('/cases', () => [...Object.keys(CASES), 'an app that sets up OpenTelemetry after the SDK'])
app.get('/mistakes', () => mistakes)
app.get('/escaped', () => escaped)

await app.listen({ port: Number(process.env.PORT) })
console.log('listening')
