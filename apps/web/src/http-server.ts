import type { Logger } from '@vittas/runtime'
import { serve, type ServerRequest } from 'srvx'
import { BodyTooLargeError, limitRequestBody } from 'srvx/body-limit'
import { staticMiddleware } from 'srvx/static'
import { compress } from './compression'
import { CLIENT_ADDRESS_HEADER, clientAddressOf } from './server/client-address'

const ONE_YEAR_SECONDS = 31_536_000

/** Bun's default is 10 seconds. Testing an AI connection before saving can take longer. */
const IDLE_TIMEOUT_SECONDS = 60

const MB = 1024 * 1024
/** One part of an import, and the form around it */
const MAX_PART_BYTES = 9 * MB
/** Anyone can send a body without signing in, and reading JSON takes many times its size in memory */
const MAX_BODY_BYTES = MB

/** Reads the body before the app does, unless it is a part of an import */
async function withSmallBody(request: Request) {
  if (!request.body || new URL(request.url).pathname.startsWith('/api/imports/')) return request
  const body = await limitRequestBody(request, MAX_BODY_BYTES).bytes()
  return new Request(request, { method: request.method, body })
}

type HttpServerOptions = {
  port: number
  /** The files of the build that browsers load */
  files: string
  /** Whether a reverse proxy has to be in front. Only then does X-Forwarded-For say who called. */
  isBehindProxy: boolean
  fetch: (request: Request) => Response | Promise<Response>
  log: Logger
}

/** What every answer needs, whether it is a page, the API or a file. During development Vite does this instead. */
export function startHttpServer({ port, files, isBehindProxy, fetch, log }: HttpServerOptions) {
  function nameSender({ ip, headers }: ServerRequest) {
    const sender = clientAddressOf({
      address: ip,
      forwardedFor: headers.get('x-forwarded-for'),
      isBehindProxy,
    })
    if (sender) headers.set(CLIENT_ADDRESS_HEADER, sender)
    else headers.delete(CLIENT_ADDRESS_HEADER)
  }

  async function answer(request: ServerRequest) {
    try {
      nameSender(request)
      const response = await fetch(await withSmallBody(request))
      const { status, statusText } = response
      const headers = new Headers(response.headers)
      // Going back after signing out must not show what was there before
      if (!headers.has('cache-control')) headers.set('cache-control', 'no-store')
      const body = await compress(request, response.body, headers)
      return new Response(body, { status, statusText, headers })
    } catch (error) {
      if (error instanceof BodyTooLargeError) return new Response(null, { status: 413 })
      // Whoever left does not wait for an answer
      if (!request.signal.aborted) log.error('Request failed', { error })
      return new Response(null, { status: 500 })
    }
  }

  return serve({
    port,
    silent: true,
    gracefulShutdown: false,
    maxRequestBodySize: MAX_PART_BYTES,
    bun: { idleTimeout: IDLE_TIMEOUT_SECONDS },
    middleware: [
      async (_, next) => {
        const response = await next()
        // Another site must not show Vittas in a frame and trick people into pressing its buttons
        response.headers.set('content-security-policy', "frame-ancestors 'none'")
        response.headers.set('x-content-type-options', 'nosniff')
        return response
      },
      // File names contain a hash of the content, so the browser can keep them forever
      staticMiddleware({ dir: files, maxAge: ONE_YEAR_SECONDS, immutable: true }),
    ],
    fetch: answer,
  })
}
