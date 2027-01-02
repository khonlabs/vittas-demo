import { Readable } from 'node:stream'
import { vittas } from '@vittas/koa'
import { acceptSockets, brokenParts, EVENTS, LINES, parts } from '@vittas/testing/open-answers-app'
import Application, { type Context } from 'koa'

const streams: Record<string, string> = {
  '/events': EVENTS,
  '/tools': EVENTS,
  '/words': LINES,
  '/export': 'text/csv',
  '/broken': 'text/plain',
}

function answer(ctx: Context) {
  if (ctx.path === '/order') return void (ctx.body = { id: 1 })
  ctx.status = 200
  ctx.type = streams[ctx.path] ?? EVENTS
  ctx.flushHeaders()
  if (ctx.path === '/silence') ctx.body = new Readable({ read() {} })
  else ctx.body = Readable.from(ctx.path === '/broken' ? brokenParts() : parts())
}

const app = vittas(new Application())
app.use(answer)
acceptSockets(app.listen(Number(process.env.PORT), () => console.log('listening')))
