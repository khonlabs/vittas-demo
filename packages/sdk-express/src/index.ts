import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  isInRequest,
  offer,
  replaceMethod,
  safely,
  start,
  startAlone,
  traceFunction,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { traceAnswers } from './answers'
import { type App, routerOf } from './express'
import { prepare } from './layers'
import { follow } from './request'

export {
  counter,
  flush,
  gauge,
  histogram,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
}

function traceApp(app: App) {
  traceAnswers(app)
  let isOffered = false
  replaceMethod(app, 'handle', (handle) =>
    traceFunction(handle as App['handle'], ([request, response]) => {
      // Without a request on `node:http` there is no trace, such as with a made-up request in a test
      if (!isInRequest()) return undefined
      // By now the app has set up its own OpenTelemetry, if it has one. Going first would keep it from sending anything.
      if (!isOffered) offer()
      isOffered = true
      follow(request, response)
      const router = routerOf(app)
      if (router) prepare(router)
      return undefined
    }),
  )
}

/** Every version of Express has these */
type ExpressApp = { use: AnyFunction; render: AnyFunction; response: object }

/**
 * Sends every step of an Express app to Vittas, with its logs and metrics. Routes can be added before or after it.
 *
 * ```ts
 * const app = vittas(express())
 * ```
 */
export function vittas<A extends ExpressApp>(app: A, options?: VittasOptions): A {
  startAlone('express', options)
  // An app that sends no traces is left as it was
  if (getRuntime()) safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('express', options)
