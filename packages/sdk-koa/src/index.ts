import { setImmediate } from 'node:timers'
import {
  type AnyFunction,
  counter,
  flush,
  gauge,
  getRuntime,
  histogram,
  offer,
  safely,
  start,
  startAlone,
  traceGraphQL,
  traceJob,
  traceQueue,
  traceService,
  type VittasOptions,
} from '@vittas/sdk'
import { rememberGiven } from './given'
import type { App, Context, Run } from './koa'
import type { RequestState } from './request'
import { follow } from './states'
import { timeApp } from './timing'
import { watchContexts } from './watch-contexts'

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

/**
 * The work of all functions of the app. Koa makes the answer in what it gives to `then`, so that is where the time of it is.
 * Nobody else may listen to the work: a failure that Koa and the app leave unhandled has to end the process, as it does without the SDK.
 */
class Work implements Promise<unknown> {
  readonly [Symbol.toStringTag] = 'Promise'
  readonly #work: Promise<unknown>
  readonly #state: RequestState

  constructor(work: Promise<unknown>, state: RequestState) {
    this.#work = work
    this.#state = state
  }

  // eslint-disable-next-line unicorn/no-thenable -- it stands for a Promise
  then: Promise<unknown>['then'] = (respond, onError) =>
    this.#work.then(respond && ((value) => this.#state.write(() => respond(value))), onError)

  catch: Promise<unknown>['catch'] = (onError) => this.#work.catch(onError)

  finally: Promise<unknown>['finally'] = (onSettled) => this.#work.finally(onSettled)
}

// An app that joins its functions by itself can ask for this
Object.setPrototypeOf(Work.prototype, Promise.prototype)

const traced = new WeakSet<App>()

function traceApp(app: App) {
  if (traced.has(app)) return
  traced.add(app)
  rememberGiven(app)
  timeApp(app)
  watchContexts(app.context)
  const handleRequest = app.handleRequest.bind(app)
  const handleFollowed = (context: Context, run: Run) => {
    const state = safely(() => follow(context))
    return handleRequest(context, state ? (...given) => new Work(run(...given), state) : run)
  }
  // It is a method of the class, so it is not one of the fields that the app finds on its own
  Object.defineProperty(app, 'handleRequest', { value: handleFollowed, configurable: true, writable: true })
}

/** Every version of Koa has these */
type KoaApp = { use: AnyFunction; callback: AnyFunction; middleware: unknown[] }

/**
 * Sends every step of a Koa app to Vittas, with its logs and metrics. Middleware can be added before or after it,
 * but call it before `app.listen()` or `app.callback()`.
 *
 * ```ts
 * const app = vittas(new Koa())
 * ```
 */
export function vittas<A extends KoaApp>(app: A, options?: VittasOptions): A {
  startAlone('koa', options)
  // An app that sends no traces is left as it was
  if (!getRuntime()) return app
  // An app can set up its own OpenTelemetry right after this, and that one comes first
  setImmediate(offer)
  safely(() => traceApp(app as unknown as App))
  return app
}

/** For processes without a web server, such as queue workers. Use it with `traceJob`. */
export const startVittas = (options?: VittasOptions) => start('koa', options)
