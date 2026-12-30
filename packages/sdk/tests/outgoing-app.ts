import http, { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { context, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { TraceIdRatioBasedSampler, TracerProvider } from '@opentelemetry/sdk-trace'
import { sendContext, setRoute, start } from '@vittas/sdk'

const { OWN_RATIO } = process.env
if (OWN_RATIO) {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  trace.setGlobalTracerProvider(
    new TracerProvider({ sampler: new TraceIdRatioBasedSampler(Number(OWN_RATIO)) }),
  )
}
start('express')
/** The OpenTelemetry of the app sees its requests, but not the client that it calls others with */
const inOwnSpan = <T>(run: () => T) =>
  OWN_RATIO ? trace.getTracer('app').startActiveSpan('request', run) : run()

const TRACE_PARENT = 'traceparent'
const OTHER = `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`

/** The other service, which answers with every `traceparent` that it got */
const echo = createServer(({ url, rawHeaders }, response) => {
  if (url === '/slow') return
  if (url === '/long') return response.end('x'.repeat(3_000_000))
  const sent = rawHeaders.filter(
    (_, index) => index % 2 && rawHeaders[index - 1]!.toLowerCase() === TRACE_PARENT,
  )
  response.writeHead(url === '/broken' ? 503 : 200).end(JSON.stringify(sent))
})
await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve))
const { port } = echo.address() as AddressInfo
const address = (path: string) => `http://user:secret@127.0.0.1:${port}${path}`

type Send = (
  path: string,
  headers: http.OutgoingHttpHeaders | string[],
  signal?: AbortSignal,
) => Promise<string>

const CLIENTS: Record<string, Send> = {
  fetch: async (path, headers, signal) => {
    // `fetch` refuses an address with a password
    const response = await fetch(address(path).replace('user:secret@', ''), {
      headers: headers as Record<string, string>,
      signal: signal ?? null,
    })
    return response.text()
  },
  'node:http': (path, headers, signal) =>
    new Promise((resolve, reject) => {
      http
        .get(address(path), { headers, signal }, async (response) =>
          resolve(await new Response(response as never).text()),
        )
        .on('error', reject)
    }),
}

/** Looks at the status and nothing else */
const ONLY_STATUS: Record<string, () => Promise<unknown>> = {
  // `fetch` reads a short answer by itself. Node.js finds out later that nobody reads a long one, and Bun never does.
  fetch: async () => (await fetch(`http://127.0.0.1:${port}${process.versions.bun ? '/' : '/long'}`)).status,
  'node:http': () =>
    new Promise((resolve) => http.get(address('/'), ({ statusCode }) => resolve(statusCode))),
}

function collectGarbage() {
  if (process.versions.bun) return
  setFlagsFromString('--expose-gc')
  runInNewContext('gc')()
}

const headersOf = ({ headers: { host, connection, ...rest } }: IncomingMessage) => rest

const CASES: Record<string, (send: Send, request: IncomingMessage) => Promise<unknown>> = {
  'sends no header': (send) => send('/orders/42?token=secret', {}),
  'passes on what it got': (send, request) => send('/', headersOf(request)),
  'writes it by itself': (send) => send('/', { TraceParent: sendContext()[TRACE_PARENT]! }),
  // As the OpenTelemetry of the app does, when it continues the same trace as the SDK
  'traces by itself': (send) =>
    send('/', { [TRACE_PARENT]: sendContext()[TRACE_PARENT]!.replace(/-\w{16}-/, `-${'2'.repeat(16)}-`) }),
  'asks for another trace': (send) => send('/', { [TRACE_PARENT]: OTHER }),
  'reports to Sentry': (send) => send('/api/42/envelope/?sentry_version=7&sentry_key=abc', {}),
  broken: (send) => send('/broken', {}),
  'gives up': (send) => send('/slow', {}, AbortSignal.timeout(20)).catch((error: Error) => error.name),
  'is told to stop': async (send) => {
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 20)
    return send('/slow', {}, stop.signal).catch((error: Error) => error.name)
  },
}

/** Answers when the connection of the unread answer is gone */
async function leaveUnread(getStatus: () => Promise<unknown>) {
  const status = await getStatus()
  await wait(300)
  collectGarbage()
  echo.closeAllConnections()
  await wait(100)
  return status
}

/** Finds what the address names */
function pick<T>(from: Record<string, T>, name: string) {
  const found = new Map(Object.entries(from)).get(name)
  if (typeof found !== 'function') throw new Error(`There is no ${name}`)
  return found
}

const app = createServer(async (request, response) => {
  const [client, name] = decodeURIComponent(request.url!).slice(1).split('/') as [string, string]
  setRoute('/:client/:case')
  const answer =
    name === 'does not read'
      ? leaveUnread(pick(ONLY_STATUS, client))
      : inOwnSpan(() => pick(CASES, name)(pick(CLIENTS, client), request))
  response.end(JSON.stringify(await answer))
})

/** Every request comes in here first, as with a server that has a part of the app for each host */
createServer((request, response) => void app.emit('request', request, response)).listen(
  Number(process.env.PORT),
  () => console.log('listening'),
)
