import { vittas } from '@vittas/hono'
import { Hono } from 'hono'
import { compress } from 'hono/compress'

/** Every kind of body that an app can give to `Bun.serve()` */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const encoder = new TextEncoder()

async function* parts() {
  yield encoder.encode('first,')
  await wait(20)
  yield encoder.encode('second')
}

function stream() {
  const reading = parts()
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reading.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
  })
}

const upstream = Bun.serve({
  port: 0,
  routes: {
    '/text': () => new Response('from another service'),
    '/stream': () => new Response(stream(), { headers: { 'content-type': 'text/event-stream' } }),
    '/zipped': () =>
      new Response(Bun.gzipSync('data: 1\n\n'.repeat(50)), {
        headers: { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' },
      }),
  },
})
const ask = (path: string) => fetch(new URL(path, upstream.url))
const again = (response: Response) => new Response(response.body, response)

const file = Bun.file(import.meta.path)
const Before = Response
class OwnAnswer extends Response {}

const bodies: Record<string, () => Response | Promise<Response>> = {
  text: () => new Response('text'),
  nothing: () => new Response(null, { status: 204 }),
  blob: () => new Response(new Blob(['blob'])),
  form: () => new Response(new URLSearchParams('a=1')),
  file: () => new Response(file),
  'part of a file': () => new Response(file.slice(0, 5)),
  'stream of a file': () => new Response(file.stream()),
  stream: () => new Response(stream()),
  'stream with a length': () => new Response(stream(), { headers: { 'content-length': '12' } }),
  'direct stream': () =>
    new Response(
      new ReadableStream({
        type: 'direct',
        async pull(controller: { write: (part: string) => void; close: () => void }) {
          controller.write('first,')
          await wait(20)
          controller.write('second')
          controller.close()
        },
      } as never),
    ),
  generator: () => new Response(parts() as never),
  'changed stream': () => new Response(stream().pipeThrough(new TransformStream())),
  'half of a stream': () => new Response(stream().tee()[0]),
  'half of a file': () => new Response(file.stream().tee()[0]),
  'own class': () =>
    new OwnAnswer(stream(), {
      status: 201,
      statusText: 'Made',
      headers: [
        ['set-cookie', 'a=1'],
        ['set-cookie', 'b=2'],
      ],
    }),
  'text again': () => again(new Response('text')),
  'long text again': () => again(new Response('text'.repeat(100_000))),
  'stream again': () => again(new Response(stream(), { headers: { 'content-type': 'text/plain' } })),
  'text of another service': () => ask('/text'),
  'stream of another service': () => ask('/stream'),
  'zipped stream of another service': () => ask('/zipped'),
  'zipped stream again': async () => again(await ask('/zipped')),
  // What an app can compare
  classes: () => {
    const own = new OwnAnswer('x')
    const plain = new Response('x')
    return Response.json([
      own instanceof Response && own instanceof Before && own instanceof OwnAnswer,
      own.constructor === OwnAnswer && plain.constructor === Response,
      Response.name,
      Response.length,
      Object.keys(plain),
      new ReadableStream().constructor === ReadableStream,
      new TransformStream() instanceof TransformStream,
    ])
  },
}

const app = vittas(new Hono())
app.use('/zip/*', compress())
app.get('/zip/:kind', (c) => bodies[c.req.param('kind')]!())
app.get('/:kind', (c) => bodies[c.req.param('kind')]!())

Bun.serve({ port: Number(process.env.PORT), fetch: app.fetch })
console.log('listening')
