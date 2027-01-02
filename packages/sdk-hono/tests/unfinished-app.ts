import { serve } from '@hono/node-server'
import { vittas } from '@vittas/hono'
import { Hono } from 'hono'

/** Uploads whose caller leaves before all of the body has arrived */
const app = new Hono()
vittas(app)

app.post('/json', async function readOrder(context) {
  return context.json(await context.req.json())
})
app.post('/file', async function saveFile(context) {
  let size = 0
  for await (const part of context.req.raw.body!) size += part.length
  return context.text(String(size))
})
app.post('/failed-file', async function saveFile(context) {
  await context.req.text().catch(() => {})
  throw new Error('The disk is full')
})
app.onError((_, context) => context.text('failed', 500))

const port = Number(process.env.PORT)
if (process.versions.bun) Bun.serve({ port, fetch: app.fetch })
else serve({ port, fetch: app.fetch })
console.log('listening')
