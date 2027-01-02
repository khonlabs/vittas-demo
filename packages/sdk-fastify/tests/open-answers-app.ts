import type { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import websocket from '@fastify/websocket'
import { vittas } from '@vittas/fastify'
import { brokenParts, EVENTS, LINES, writeNothing, writeParts } from '@vittas/testing/open-answers-app'
import fastify, { type FastifyReply } from 'fastify'

const app = vittas(fastify())
await app.register(websocket)

const answerWith =
  (write: (response: ServerResponse) => unknown) => (_request: unknown, reply: FastifyReply) => {
    reply.hijack()
    void write(reply.raw)
  }

app.get(
  '/events',
  answerWith((response) => writeParts(response, EVENTS)),
)
app.post(
  '/tools',
  answerWith((response) => writeParts(response, EVENTS)),
)
app.post(
  '/words',
  answerWith((response) => writeParts(response, LINES)),
)
app.get('/silence', answerWith(writeNothing))
app.get(
  '/export',
  answerWith((response) => writeParts(response, 'text/csv')),
)
app.get('/broken', (_, reply) => reply.type('text/plain').send(Readable.from(brokenParts())))
app.route({ method: ['GET', 'POST'], url: '/order', handler: async () => ({ id: 1 }) })
app.get('/chat', { websocket: true }, () => {})

await app.listen({ port: Number(process.env.PORT) })
console.log('listening')
