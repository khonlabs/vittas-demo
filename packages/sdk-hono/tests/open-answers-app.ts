import { serve } from '@hono/node-server'
import { vittas } from '@vittas/hono'
import { acceptSockets, answers } from '@vittas/testing/open-answers-app'
import { Hono } from 'hono'
import { compress } from 'hono/compress'

const app = vittas(new Hono<{ Bindings: { upgrade: (request: Request) => boolean } }>())
  .get('/events', answers.events)
  .post('/tools', answers.tools)
  .post('/words', answers.words)
  .get('/silence', answers.silence)
  .get('/export', answers.export)
  .get('/broken', answers.broken)
  .use('/zipped/*', compress())
  .get('/zipped/export', answers.export)
  .get('/zipped/broken', answers.broken)
  .on(['GET', 'POST'], '/order', (c) => c.json({ id: 1 }))
  .get('/chat', (c) => (c.env.upgrade(c.req.raw) ? c.body(null) : c.text('Expected a WebSocket', 400)))

const port = Number(process.env.PORT)
if (process.versions.bun) {
  Bun.serve({ port, fetch: app.fetch, websocket: { message() {} } })
  console.log('listening')
} else acceptSockets(serve({ port, fetch: app.fetch }, () => console.log('listening')) as never)
