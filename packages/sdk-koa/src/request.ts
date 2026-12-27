import { failWithResponse, NOTABLE_MS, now, originalOf, safely, setRoute, startStep } from '@vitthas/sdk'
import { type App, type Context, type Layer, type Middleware, routerOf } from './koa'

/** One request, from when Koa made its context until the answer is sent */
export class RequestState {
  readonly #app: App
  readonly #context: Context
  /** Routes whose handler called `next()`, so another one may have answered */
  readonly #passed = new Set<Layer>()
  #answeredAt: number | undefined

  constructor(app: App, context: Context) {
    this.#app = app
    this.#context = context
    // Before the listener of the HTTP instrumentation, which ends the request span and then reads its route
    context.res.prependOnceListener('close', () => safely(() => this.#nameRequest()))
  }

  /** The route that this function has to answer. Everything else in a route or in front of it works like middleware. */
  routeOf(middleware: Middleware) {
    const isLast = ({ stack }: Layer) => originalOf(stack.at(-1)!) === originalOf(middleware)
    return this.#context.matched?.find((layer) => this.#handles(layer) && isLast(layer))
  }

  pass(route: Layer | undefined) {
    if (route) this.#passed.add(route)
  }

  #handles({ methods }: Layer) {
    return methods.includes(this.#context.method)
  }

  /** Koa makes the answer from `ctx.body` when all functions are done, which takes long for a large object */
  answered() {
    this.#answeredAt = now()
  }

  written() {
    this.#startWriting()?.end()
  }

  /** Koa could not send what the app left in `ctx.body`. Errors from before belong to the function that threw them. */
  notWritten(error: unknown) {
    const step = this.#startWriting()
    this.#answeredAt = undefined
    const endedAt = now()
    if (step) failWithResponse(this.#context.res, (answeredWith) => step.end(error, endedAt, answeredWith))
  }

  #startWriting() {
    if (this.#answeredAt === undefined) return undefined
    return startStep({
      name: 'write response',
      layer: 'request',
      native: 'ctx.body',
      notableMs: NOTABLE_MS,
      startedAt: this.#answeredAt,
    })
  }

  #nameRequest() {
    const routes = (this.#context.matched ?? this.#lookUp()).filter((layer) => this.#handles(layer))
    // A handler may call `next()` after it has answered, so when all of them did, it was the last one
    const route = routes.find((layer) => !this.#passed.has(layer)) ?? routes.at(-1)
    if (route) setRoute(String(route.path))
  }

  /** A guard that rejects a request runs before the router, which then never saw it */
  #lookUp() {
    const { path, method, host } = this.#context
    const routers = this.#app.middleware.map(routerOf).filter((router) => router !== undefined)
    return routers.flatMap((router) => router.match(router.opts.routerPath ?? path, method, host).path)
  }
}

const states = new WeakMap<Context, RequestState>()

export const stateOf = (context: Context) => states.get(context)

export function follow(app: App, context: Context) {
  const state = new RequestState(app, context)
  states.set(context, state)
  return state
}
