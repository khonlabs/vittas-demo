import type { IncomingMessage } from 'node:http'
import type { createRequire } from 'node:module'
import { currentExchange } from '@vittas/sdk'

/**
 * The parts of Next.js that the adapter reads. They are written down here, so the adapter accepts every version.
 * All of them can be missing, because only the spans and `instrumentation.ts` are a promise of Next.js.
 */

/** What Next.js finds out about a request on its way, kept on the request itself */
type RequestMeta = {
  match?: { definition?: { kind?: string; pathname?: string } }
  /** The route that it chose at first, also when it renders the page for errors in the end */
  invokeOutput?: string
}

const META = Symbol.for('NextInternalRequestMeta')

const metaOf = (request: IncomingMessage) => (request as { [META]?: RequestMeta })[META] ?? {}

/** Pages that Next.js shows in place of the one that was asked for */
export const FALLBACKS = new Set(['/_error', '/_not-found', '/_global-error', '/404', '/500'])

/** The route that Next.js chose, such as `/orders/[id]` */
export function chosenRoute(request: IncomingMessage) {
  const { match, invokeOutput } = metaOf(request)
  return [match?.definition?.pathname, invokeOutput].find((route) => route && !FALLBACKS.has(route))
}

/** Whether the request is for a page of the app router, the only place where a server action can run */
export const isForAppPage = (request: IncomingMessage) =>
  metaOf(request).match?.definition?.kind === 'APP_PAGE'

/** Work of a request with the method and the route, for steps that have no name of their own */
export function nameOfHandler() {
  const request = currentExchange()?.request
  const route = request && chosenRoute(request)
  return request && route ? `${request.method} ${route}` : undefined
}

type Loaded = { _cache: Record<string, unknown>; createRequire: typeof createRequire }

/** Asked at run time, because a bundler would follow an import and put a second copy of what we look for into the app */
const modules = () => process.getBuiltinModule('node:module') as unknown as Loaded

const loadedFile = (path: RegExp) => Object.keys(modules()._cache).find((file) => path.test(file))

/** A module of the copy of Next.js that runs the app. `path` starts at `next/dist/server`. */
export function requireFromNext(path: string): unknown {
  const server = loadedFile(/[\\/]next[\\/]dist[\\/]server[\\/]next-server\.js$/)
  return server && modules().createRequire(server)(`./${path}`)
}

const INSTRUMENTATION = /[\\/]server[\\/]instrumentation\.js$/

let folder: string | undefined

/** The folder that `next build` wrote to, usually `.next`. Next.js has loaded `instrumentation.ts` from there. */
export const buildFolder = () => (folder ??= loadedFile(INSTRUMENTATION)?.replace(INSTRUMENTATION, ''))
