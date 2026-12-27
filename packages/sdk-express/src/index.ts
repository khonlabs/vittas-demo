import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  replaceMethods,
  safely,
  start,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VitthasOptions,
  wrapFunction,
} from '@vitthas/sdk'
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
  type VitthasOptions,
}

function traceApp(app: App) {
  traceAnswers(app)
  replaceMethods(app, (name, handle) => {
    if (name !== 'handle') return undefined
    return wrapFunction(handle as App['handle'], (call, [request, response]) => {
      safely(() => {
        follow(app, request, response)
        const router = routerOf(app)
        if (router) prepare(router)
      })
      return call()
    })
  })
}

/** Every version of Express has these */
type ExpressApp = { use: AnyFunction; render: AnyFunction; response: object }

/**
 * Sends every step of an Express app to Vitthas, with its logs and metrics. Routes can be added before or after it.
 *
 * ```ts
 * const app = vitthas(express())
 * ```
 */
export function vitthas<A extends ExpressApp>(app: A, options?: VitthasOptions): A {
  start('express', options)
  // An app that sends no traces is left as it was
  if (getRuntime()) safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVitthas = (options?: VitthasOptions) => start('express', options)
