import { errorIn, type Next, setError, setRoute, whenAnswered } from '@vittas/sdk'
import type { Layer, Params, Request, Response, Route, RouteLayer, Router } from './express'
import { findRoute, pathnameOf, patternFromValues, patternOf, PROBE, rememberRouter, routeOf } from './paths'

/** Files are found by their own path, so a route that comes later says nothing about them */
const FILES = 'serveStatic'

/** A router that is working on the request */
type Place = {
  router: Router
  /** Path of this router, as the caller wrote it */
  baseUrl: string
  /** The same path as the app wrote it, such as `/tenants/:tenant` */
  pattern: string
  /** What is left of the path inside this router */
  path: string
  outer: Place | undefined
  /** The one that is running, or that ran last */
  layer?: Layer
}

/** A route that is working on the request, with its whole path as the app wrote it */
type RunningRoute = { route: Route; pattern: string }

/** Where one request is in the app. Express only knows the path that the caller wrote, so the pattern is put together here. */
export class RequestState {
  readonly #request: Request
  readonly #response: Response
  #place: Place | undefined
  /** The innermost router that ended with an error, because that is where the request ended */
  #failedIn: Place | undefined
  #route: RunningRoute | undefined
  /** The route that answered, although it went on after that */
  #answeredBy: RunningRoute | undefined
  readonly #passed = new Set<Layer>()
  /** Name of the function that is running */
  #running = ''

  constructor(request: Request, response: Response) {
    this.#request = request
    this.#response = response
    whenAnswered(response, () => this.#nameRequest())
  }

  /** Path of the router that the current function was added to */
  get module() {
    return this.#place?.pattern || undefined
  }

  get route() {
    return this.#route
  }

  /** What Express has added to the path of the current router for the function that is running. Functions of a route have none. */
  get #ownPath() {
    return (this.#request.baseUrl ?? '').slice(this.#place?.baseUrl.length)
  }

  /** Where the running function was added */
  get path() {
    const { pattern = '', layer } = this.#place ?? {}
    const own = this.#ownPath
    return own && layer ? pattern + patternOf(layer, own) : pattern
  }

  enter(layer: Layer) {
    if (this.#place) this.#place.layer = layer
  }

  /** Returns what to do when the function goes on. That can be after something else has started, as with a timeout. */
  run(name: string) {
    const place = this.#place
    this.#running = name
    return () => {
      this.#place = place
      this.#running = ''
    }
  }

  /** An error that Express knows about says why the request failed, also when no step has it, such as one of `res.sendFile()` */
  fail(error: unknown) {
    // Only an object can be recognized when a step has it already
    if (typeof error === 'object') setError(error)
  }

  /** Returns the function that Express has to call when the router did not answer */
  enterRouter(router: Router, done: Next): Next {
    const outer = this.#place
    if (outer?.layer) rememberRouter(outer.layer, router)
    const baseUrl = this.#request.baseUrl ?? ''
    const place: Place = {
      router,
      baseUrl,
      pattern: outer ? this.path : patternAround(baseUrl, this.#request.params ?? {}),
      path: pathnameOf(this.#request.url),
      outer,
    }
    // The app can have changed the address since it got there
    if (outer) outer.path = this.#ownPath + place.path
    this.#place = place
    return (...signal) => {
      const error = errorIn(signal)
      if (error !== undefined) {
        this.#failedIn ??= place
        this.fail(error)
      }
      this.#place = outer
      return done(...signal)
    }
  }

  /** Returns the function that Express has to call when the route did not answer */
  enterRoute(layer: RouteLayer, next: Next): Next {
    const before = this.#route
    const pattern = routeOf(layer, this.#place?.pattern ?? '', pathnameOf(this.#request.url))
    const own = { route: layer.route, pattern }
    this.#route = own
    return (...signal) => {
      // An error keeps its route
      if (errorIn(signal) === undefined) {
        if (this.#response.writableEnded) this.#answeredBy ??= own
        this.#passed.add(layer)
        this.#route = before
      }
      return next(...signal)
    }
  }

  #nameRequest() {
    const route = (this.#answeredBy ?? this.#route)?.pattern ?? this.#findRoute()
    if (route) setRoute(route)
  }

  /** A guard that rejects a request runs before its route */
  #findRoute() {
    if (this.#running === FILES) return undefined
    if (this.#place) this.#place.path = this.#ownPath + pathnameOf(this.#request.url)
    const search = { method: this.#request.method ?? 'GET', passed: this.#passed, tried: new Map() }
    for (let place = this.#failedIn ?? this.#place; place; place = place.outer) {
      const found = findRoute(place.router, place.path, place.pattern, search)
      if (found) return found.route
    }
    return undefined
  }
}

/** An app that is not measured can have this one inside. Nothing says where its parameters are, so every place that has the value counts. */
const patternAround = (baseUrl: string, params: Params) =>
  patternFromValues(baseUrl, params, () =>
    Object.fromEntries(Object.keys(params).map((name) => [name, PROBE])),
  )

const states = new WeakMap<object, RequestState>()

export const stateOf = (request: object) => states.get(request)

/** An app inside another one shares the request */
export function follow(request: Request, response: Response) {
  if (!states.has(request)) states.set(request, new RequestState(request, response))
}
