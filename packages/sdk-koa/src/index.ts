import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  safely,
  start,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VitthasOptions,
} from '@vitthas/sdk'
import type { App } from './koa'
import { traceMiddleware } from './middleware'
import { follow, stateOf } from './request'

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
  const { middleware } = app
  for (const [position, each] of middleware.entries()) middleware[position] = traceMiddleware(app, each)

  const use = app.use.bind(app)
  app.use = (added) =>
    // Koa says itself what is wrong with anything else
    use(typeof added === 'function' ? (safely(() => traceMiddleware(app, added)) ?? added) : added)

  const handleRequest = app.handleRequest.bind(app)
  app.handleRequest = (context, run) => {
    const state = safely(() => follow(app, context))
    if (!state) return handleRequest(context, run)
    const handled = handleRequest(context, async (own) => {
      await run(own)
      state.answered()
    })
    handled.then(
      () => safely(() => state.written()),
      () => {},
    )
    return handled
  }

  const { onerror } = app.context
  app.context.onerror = function onErrorTraced(this: Parameters<typeof stateOf>[0], error) {
    if (error) safely(() => stateOf(this)?.notWritten(error))
    onerror.call(this as never, error)
  }
}

/** Every version of Koa has these */
type KoaApp = { use: AnyFunction; callback: AnyFunction; middleware: unknown[] }

/**
 * Sends every step of a Koa app to Vitthas, with its logs and metrics. Middleware can be added before or after it,
 * but call it before `app.listen()` or `app.callback()`.
 *
 * ```ts
 * const app = vitthas(new Koa())
 * ```
 */
export function vitthas<A extends KoaApp>(app: A, options?: VitthasOptions): A {
  start('koa', options)
  // An app that sends no traces is left as it was
  if (getRuntime()) safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVitthas = (options?: VitthasOptions) => start('koa', options)
