import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { vittas } from '@vittas/express'
import type Express from 'express'
import type { ErrorRequestHandler, RequestHandler } from 'express'

/** Apps that can notice what the SDK changes. Each one was different with it at some point, or would be if the SDK were written in another way. */
const { default: express }: { default: typeof Express } = await import(process.env.EXPRESS ?? 'express')

type Layer = { handle: unknown }
type Json = Express.Response['json']

const layersOf = (app: Express.Express) =>
  ((app as { _router?: Express.Router })._router ?? app.router).stack as Layer[]

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const unhandled: string[] = []
process.on('unhandledRejection', (error: Error) => unhandled.push(error.message))

const cases: Record<string, (app: Express.Express) => unknown> = {
  'an app finds its own function in a router and takes it out'(app) {
    const block: RequestHandler = (_, response) => void response.send('blocked')
    app.get('/unblock', (_, response) => {
      const layers = layersOf(app)
      layers.splice(
        layers.findIndex(({ handle }) => handle === block),
        1,
      )
      response.send('done')
    })
    app.use(block)
    app.use((_, response) => void response.send('open'))
    return ['/', '/unblock', '/']
  },
  'an app puts another function in a layer'(app) {
    app.use(async (_, response) => void response.send('first'))
    app.get('/swap', () => {})
    app.use(((error, _request, response, _next) => {
      if (!response.headersSent) response.send(`failed ${error}`)
    }) satisfies ErrorRequestHandler)
    setTimeout(() => {
      const layer = layersOf(app).find(({ handle }) => (handle as { name: string }).name === '')!
      layer.handle = (_: unknown, response: Express.Response) => void response.send('second')
    }, 100)
    return ['/', '/later']
  },
  'an app changes `json` of all answers after it was made'(app) {
    app.get('/', (_, response) => void response.json({ ok: true }))
    const { json } = express.response
    express.response.json = function (this: Express.Response, body: unknown) {
      this.setHeader('x-changed', 'yes')
      return json.call(this, body)
    } as Json
    // Only for this case, which is the last one that answers with it
    setTimeout(() => (express.response.json = json), 500)
    return ['/']
  },
  'an app inside another one answers with the `json` of the outer one'(app) {
    app.get('/', (_, response) => void response.json({ ok: true }))
    const outer = express()
    outer.response.json = function (this: Express.Response, body: unknown) {
      return this.send(`outer ${JSON.stringify(body)}`)
    } as Json
    outer.use(app)
    outer.get('/unused', () => {})
    return { app: outer, paths: ['/'] }
  },
  'a handler returns a Promise whose failure it handles itself'(app) {
    app.get('/', (_, response) => {
      const work = wait(1).then(() => {
        throw new Error('handled by the app')
      })
      work.catch(() => response.status(503).send('later'))
      return work as unknown as void
    })
    return ['/']
  },
  'a function calls `next()` after it has answered'(app) {
    app.get('/', (_request, response, next) => {
      response.send('answered')
      next()
    })
    app.use((_request, _response, next) => next())
    app.use((_request, _response) => {})
    return ['/']
  },
  'functions leave their router and their route in every way'(app) {
    const router = express.Router()
    router.use((request, _response, next) => next(request.path === '/out' ? 'router' : undefined))
    router.get('/:id', (_request, _response, next) => next('route'))
    router.get('/:id', (request, response) => void response.send(`second ${request.params.id}`))
    app.use('/in', router)
    app.use(
      (request, response) => void response.send(`${request.baseUrl}|${request.url}|${request.originalUrl}`),
    )
    return ['/in/7?a=1', '/in/out?a=1', '/%zz', '//twice']
  },
  'an app counts who listens to its answers'(app) {
    app.get('/', (_, response) => {
      const events = ['close', 'finish', 'error'].map((event) => response.listenerCount(event))
      // Express itself adds one when it makes the answer
      response.send(events.join())
    })
    return ['/']
  },
  'an app writes to a field of the request that Express uses'(app) {
    app.use((request, _response, next) => {
      Object.assign(request, { route: '/mine' })
      next()
    })
    app.use(function second(request, response) {
      response.send(String(request.route))
    })
    return ['/']
  },
  'a router contains itself'(app) {
    const router = express.Router()
    app.use((_, response) => void response.status(401).send('no'))
    router.use('/:a', router)
    router.use('/:b', router)
    app.use(router)
    return [`/${'a/'.repeat(40)}`]
  },
}

type Answer = { status: number; headers: Record<string, string>; body: string }

async function answersOf(name: string): Promise<Answer[]> {
  const [, build] = Object.entries(cases).find(([known]) => known === name) ?? []
  if (!build) throw new Error(`There is no case ${name}`)
  const app = vittas(express())
  const made = build(app) as string[] | { app: Express.Express; paths: string[] }
  const { app: outer, paths } = Array.isArray(made) ? { app, paths: made } : made
  const server = createServer(
    outer as unknown as (request: IncomingMessage, response: ServerResponse) => void,
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const answers: Answer[] = []
  for (const path of paths) {
    if (path === '/later') await wait(150)
    const response = await fetch(`http://127.0.0.1:${port}${path}`)
    const { date, ...headers } = Object.fromEntries(response.headers)
    answers.push({ status: response.status, headers, body: await response.text() })
  }
  server.close()
  return answers
}

const server = createServer(async (request, response) => {
  const name = decodeURIComponent(request.url!.slice(1))
  const answer =
    name === 'cases' ? Object.keys(cases) : name === 'unhandled' ? unhandled : await answersOf(name)
  response.end(JSON.stringify(answer))
})
server.listen(Number(process.env.PORT), () => console.log('listening'))
