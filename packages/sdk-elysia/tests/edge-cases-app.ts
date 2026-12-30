import { AsyncLocalStorage } from 'node:async_hooks'
import { node } from '@elysiajs/node'
import { traceService, vittas } from '@vittas/elysia'
import { Elysia, file, status, t } from 'elysia'

/*
 * What Elysia allows but few apps do. Every route here once answered something else with the SDK, or had a trace that was wrong.
 * `edge-cases.test.ts` compares the answers of this app with and without the SDK, and looks at the traces.
 */

const isBun = typeof Bun !== 'undefined'
const SETTINGS = { default: {}, precompile: { precompile: true }, dynamic: { aot: false } }

const user = () => ({ user: 'somchai' })
const greet = ({ user }: { user?: string }) => `Hello ${user}`
/** Elysia takes these at run time, and leaves some of them out of its types */
type Options = object

async function* parts() {
  yield 'one,'
  yield 'two'
}

const shared = {
  beforeHandle: ({ set }: { set: { headers: object } }) => void Object.assign(set.headers, { shared: 'yes' }),
}

const socket = {
  message: (ws: { send: (text: string) => unknown }, text: unknown) => void ws.send(`got ${String(text)}`),
}

const prices = traceService({ list: () => ['1', '2'] }, 'prices')

const seen = new AsyncLocalStorage<string>()

const plugin = new Elysia({ name: 'plugin', prefix: '/plugin' })
  .use(vittas())
  .get('/constant', 'constant')
  .get('/hello/:name', ({ params }) => params.name)

const page = isBun ? ((await import('./page.html')) as { default: unknown }).default : 'page'

new Elysia({
  adapter: isBun ? undefined : node(),
  ...SETTINGS[process.env.SETTING as keyof typeof SETTINGS],
})
  .use(vittas())
  .macro({ listed: { resolve: [user] }, made: () => ({ resolve: [user] }) })
  .get('/resolve/option', greet as () => string, { resolve: user } as Options)
  .get('/resolve/list', greet as () => string, { resolve: [user] } as Options)
  .get('/resolve/macro', greet as () => string, { listed: true })
  .get('/resolve/made', greet as () => string, { made: true })
  .guard({ resolve: user } as Options, (guarded) => guarded.get('/resolve/guard', greet as () => string))
  .get('/derive/option', greet as () => string, { derive: user } as Options)
  .get('/constant/text', 'text')
  .get('/constant/page', page as string)
  .get('/constant/response', new Response('response', { status: 201 }))
  .get('/constant/promise', Promise.resolve('promise'))
  .get('/constant/promise-response', Promise.resolve(new Response('promise')))
  .get('/constant/object/:id', { object: true })
  .get('/constant/file', file('package.json'))
  .get('/ไทย', 'thai')
  .get('/users/me', () => 'me')
  .get('/users/:id', 'user')
  .get('/files/*', 'any file')
  .get('/files/:name', 'file')
  .options('/', '')
  .options('/*', '')
  .get('/waiting/:id', () => new Promise<string>(() => {}))
  .get('/settings', () => JSON.parse('{"theme":') as object)
  .all('/all', ({ request }) => request.method)
  .get('/optional/:id?', ({ params }) => params.id ?? 'none')
  .get('/shared/one', () => 'one', shared)
  .get('/shared/two', () => 'two', shared)
  .get('/frozen', () => 'frozen', Object.freeze({ detail: { summary: 'Frozen' } }))
  .get('/empty-hook', () => 'empty', { beforeHandle: [{}, () => undefined] } as Options)
  .get('/service', prices.list)
  .get('/own-response', () => ({
    toResponse: () => new Response(new ReadableStream({ start: (stream) => stream.close() })),
  }))
  .get('/function', () => () => 'made later')
  .get('/changed', () => 'before', {
    afterHandle: (context) => {
      ;(context as { response: unknown }).response = new Response(new Blob(['after']).stream())
    },
  })
  .get('/stream/status', () => status(202, parts()))
  .get('/stream/hook', () => 'x', { beforeHandle: () => parts() })
  .get('/stream/peek', () => parts(), {
    afterHandle: async ({ response }) =>
      `first ${String((await (response as ReturnType<typeof parts>).next()).value)}`,
  })
  .get('/stream/unopened', async function* () {
    yield* []
    throw new Error('The database went away')
  })
  .post('/private', ({ body }) => body, {
    body: t.Object({ amount: t.Number() }),
    error: () => status(500, 'broken'),
  })
  .guard({}, (guarded) =>
    guarded.derive(({ query }) => ({ ...query })).get('/spread', ({ query }) => Object.keys(query).length),
  )
  .get('/cookie', 'constant', {
    cookie: t.Cookie({ id: t.Optional(t.String()) }, { secrets: 'secret', sign: ['id'] }),
  })
  .get('/hook/broken', () => 'x', {
    beforeHandle: () => {
      throw new Error('first')
    },
    error: () => {
      throw new Error('second')
    },
  })
  .get('/throw/undefined', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- what an app can do
    throw undefined
  })
  .get('/throw/null', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the same
    throw null
  })
  .get('/throw/text', () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the same
    throw 'text'
  })
  .post('/checked', ({ body }) => body, { body: t.Object({ amount: t.Number() }) })
  .get('/context', () => seen.getStore() ?? 'none', { beforeHandle: () => seen.enterWith('seen') })
  .use(plugin)
  .mount('/mounted', (request: Request) => new Response(new URL(request.url).pathname))
  .ws('/one', socket)
  .ws('/two', socket)
  .ws('/unwelcome', {
    open: () => {
      throw new Error('No room left')
    },
    error: () => 'sorry',
    message: () => {},
  })
  .ws('/resolved', {
    resolve: user,
    message: (ws: { data: { user?: string }; send: (text: string) => unknown }) =>
      void ws.send(String(ws.data.user)),
  } as Options)
  .listen(Number(process.env.PORT), () => console.log('listening'))
