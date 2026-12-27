import { safely, setRoute } from '@vitthas/sdk'
import { type App, type Layer, type Request, type Response, type Route, routerOf } from './express'
import { findRoute, pathnameOf, patternOf, routeOf } from './paths'

/** Files are found by their own path, so a route that comes later says nothing about them */
const FILES = 'serveStatic'

/** Where one request is in the app. Express only knows the path that the caller wrote, so the pattern is put together here. */
export class RequestState {
  readonly #app: App
  readonly #request: Request
  /** Path of the router that is working on the request, as the caller wrote it */
  #baseUrl = ''
  /** The same path as the app wrote it, such as `/tenants/:tenant` */
  #pattern = ''
  #route: string | undefined
  readonly #passed = new Set<Route>()
  /** Name of the last function that the request reached */
  #last = ''

  constructor(app: App, request: Request, response: Response) {
    this.#app = app
    this.#request = request
    // Before the listener of the HTTP instrumentation, which ends the request span and then reads its route
    response.prependOnceListener('close', () => safely(() => this.#nameRequest()))
  }

  /** Path of the router that the current function was added to */
  get module() {
    return this.#pattern || undefined
  }

  get route() {
    return this.#route
  }

  reach(name: string) {
    this.#last = name
  }

  /** Where the function of this layer was added */
  pathOf(layer: Layer) {
    const { baseUrl, params } = this.#request
    return this.#pattern + patternOf(layer, baseUrl.slice(this.#baseUrl.length), params)
  }

  /** Returns what to do when the router did not answer */
  enterRouter(layer: Layer) {
    const [baseUrl, pattern] = [this.#baseUrl, this.#pattern]
    this.#pattern = this.pathOf(layer)
    this.#baseUrl = this.#request.baseUrl
    return () => {
      this.#baseUrl = baseUrl
      this.#pattern = pattern
    }
  }

  /** Returns what to do when the route did not answer */
  enterRoute(layer: Layer & { route: Route }) {
    const before = this.#route
    this.#route = routeOf(layer, this.#pattern, pathnameOf(this.#request.url))
    return () => {
      this.#passed.add(layer.route)
      this.#route = before
    }
  }

  #nameRequest() {
    const route = this.#route ?? this.#findRoute()
    if (route) setRoute(route)
  }

  /** A guard that rejects a request runs before its route */
  #findRoute() {
    const router = routerOf(this.#app)
    if (!router || this.#last === FILES) return undefined
    const { method = 'GET', originalUrl } = this.#request as Request & { originalUrl: string }
    return findRoute(router, method, pathnameOf(originalUrl), this.#passed)
  }
}

const states = new WeakMap<object, RequestState>()

export const stateOf = (request: object) => states.get(request)

/** An app inside another one shares the request */
export function follow(app: App, request: Request, response: Response) {
  if (!states.has(request)) states.set(request, new RequestState(app, request, response))
}
