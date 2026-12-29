import { vittas } from '@vittas/express'
import type Express from 'express'
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express'

/** Every way that people add routes, with a guard in front of all of them that rejects who sends `x-reject` */
const { default: express }: { default: typeof Express } = await import(process.env.EXPRESS ?? 'express')

const EVERYTHING = process.env.EXPRESS === 'express-4' ? '*' : '/{*path}'

const ok = (_: Request, response: Response) => void response.send('ok')

function checkSession(request: Request, response: Response, next: NextFunction) {
  const reject = request.headers['x-reject']
  if (reject === 'answer') response.status(401).send('no')
  else next(reject === 'error' ? Object.assign(new Error('no'), { status: 401 }) : undefined)
}

const app = vittas(express())
app.use(express.static('tests/views'))

app.use(function stripPrefix(request, _response, next) {
  request.url = request.url.replace(/^\/old/, '')
  next()
})
app.get('/early/:id', (_request, response, next) => {
  response.send('ok')
  next()
})
app.use('/late', checkSession)
app.use((request, response, next) =>
  request.path.startsWith('/late') ? next() : checkSession(request, response, next),
)

app.get('/orders/:id', ok)
app.get('/late/:id', ok)
app.get(/^\/late\/files\/\d+$/, ok)

app.param('missing', (_request, _response, next) =>
  next(Object.assign(new Error('Missing'), { status: 404 })),
)
app.get('/users/:missing', ok)

app
  .route('/items/:id')
  .get(function getItem(_, response) {
    response.send('ok')
  })
  .all(function notAllowed(_, response) {
    response.status(405).send('no')
  })
app.get(
  '/own-errors',
  function answer(_: Request, response: Response) {
    response.send('ok')
  },
  ((error, _request, _response, next) => next(error)) satisfies ErrorRequestHandler,
)

app.get('/stream/:id', (_request, response, next) => {
  response.writeHead(200, { 'content-type': 'text/plain' }).flushHeaders()
  next('route')
})
app.get('/stream/:name', (_, response) => void response.end('ok'))

/** A router that the app calls itself, such as one that it loads when it is needed */
const lazy = express.Router()
lazy.get('/:id', ok)
app.use('/lazy', (request, response, next) => lazy(request, response, next))

/** Parameters of the routers around it are in `request.params` too */
const teams = express.Router({ mergeParams: true })
teams.get('/list', ok)
const organizations = express.Router({ mergeParams: true })
organizations.use('/teams/:team', teams)
app.use('/organizations/:organization', organizations)

const admin = express()
admin.param('id', (_request, _response, next) => setTimeout(next, 3))
admin.use('/secrets', (_, response) => void response.status(403).send('no'))
admin.get('/secrets/:id', ok)
admin.get('/people/:id', ok)
app.use('/admin', admin)

app.use('/graphql', function graphqlServer(_, response) {
  response.json({ data: null })
})
app.get('/send-file', function sendMissing(_, response) {
  response.sendFile('/no/such/file')
})
app.get('/request-next', function failElsewhere(request) {
  request.next!(new Error('Given to request.next'))
})

app.get(EVERYTHING, function page(_, response) {
  if (!response.headersSent) response.send('page')
})
app.use(function onError(error, _request, response, next) {
  if (response.headersSent) return next(error)
  response.status((error as { status?: number }).status ?? 500).send((error as Error).message)
} satisfies ErrorRequestHandler)

app.listen(Number(process.env.PORT), () => console.log('listening'))
