import { createHash } from 'node:crypto'
import type { Server, ServerResponse } from 'node:http'
import { pipeline, Readable } from 'node:stream'

/** How long a sample app takes until the first part of an answer that stays open, and then until its end. A busy machine stops for 200 ms. */
export const FIRST_PART_MS = 1000
export const REST_MS = 1000

export const EVENTS = 'text/event-stream'
export const LINES = 'application/x-ndjson'

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const LATER_WORK = 'looked up the second part'

export async function* parts() {
  await wait(FIRST_PART_MS)
  yield 'data: 1\n\n'
  await wait(REST_MS)
  console.log(LATER_WORK)
  yield 'data: 2\n\n'
}

export const BROKEN = 'The model stopped'

export async function* brokenParts() {
  yield 'The answer is'
  await wait(50)
  throw new Error(BROKEN)
}

/** An answer whose headers go out long before its first part */
function streamParts(contentType: string, reading: AsyncGenerator<string> = parts()) {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    async pull(controller) {
      const { done, value } = await reading.next()
      if (done) controller.close()
      else controller.enqueue(encoder.encode(value))
    },
  })
  return new Response(body, { headers: { 'content-type': contentType } })
}

/** What every sample app answers, by the last part of the address, for frameworks that answer with a `Response` */
export const answers = {
  events: () => streamParts(EVENTS),
  tools: () => streamParts(EVENTS),
  words: () => streamParts(LINES),
  // An event stream on which nothing ever happens
  silence: () => new Response(new ReadableStream(), { headers: { 'content-type': EVENTS } }),
  export: () => streamParts('text/csv'),
  // An answer that the caller only gets a part of
  broken: () => streamParts('text/plain', brokenParts()),
  order: () => Response.json({ id: 1 }),
}

export const answerWeb = (name: string) => answers[name as keyof typeof answers]()

/** The same on `node:http` */
export async function writeParts(response: ServerResponse, contentType: string) {
  response.writeHead(200, { 'content-type': contentType })
  response.flushHeaders()
  for await (const part of parts()) response.write(part)
  response.end()
}

/** Breaks the answer off as `pipeline()` of Node.js does */
export function writeBroken(response: ServerResponse) {
  response.writeHead(200, { 'content-type': 'text/plain' })
  pipeline(Readable.from(brokenParts()), response, () => {})
}

export function writeNothing(response: ServerResponse) {
  response.writeHead(200, { 'content-type': EVENTS })
  response.flushHeaders()
}

/** What RFC 6455 adds to the key of the caller */
const ACCEPTS = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/** The smallest server for WebSockets. Whatever the caller sends, such as that it leaves, closes the connection. */
export function acceptSockets(server: Pick<Server, 'on'>) {
  server.on('upgrade', ({ headers }, socket) => {
    const accepted = createHash('sha1').update(`${headers['sec-websocket-key']}${ACCEPTS}`).digest('base64')
    const head = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade']
    socket.write(`${[...head, `Sec-WebSocket-Accept: ${accepted}`].join('\r\n')}\r\n\r\n`)
    socket.on('data', () => socket.end())
  })
}
