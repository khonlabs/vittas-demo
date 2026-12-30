import {
  contexts,
  type EndFailed,
  failEntry,
  failureOf,
  failWithResponse,
  NOTABLE_MS,
  now,
  setError,
  setRoute,
  startStep,
  whenAnswered,
} from '@vittas/sdk'
import type { Context, Layer, Router } from './koa'
import { answering, type AppRouters, pathIn, routersOf } from './routes'

/** What nginx writes down for a caller that left. It stands for no failure of the app. */
const CALLER_LEFT = 499

/** Where `koa-mount` has put something, and the path that this gets to see */
type Mount = { base: string; inside: string }

/** One request, from when Koa has made its context until the answer is sent */
export class RequestState {
  /** What koa-mount and routers have put on the context */
  readonly put: Pick<Context, 'router' | 'mountPath'> = {}
  /** For when the function that seems to answer turns out to have a router inside */
  whenRouter: (() => void) | undefined
  readonly #context: Context
  /** What fails after the functions of the app are done, such as a stream, still belongs to the request */
  readonly #inside = contexts.active()
  readonly #routers: Router[] = []
  readonly #mounts: Mount[] = []
  /** The apps that the request got to, and where they are mounted */
  readonly #apps = new Map<AppRouters, string>()
  /** The app whose function started last */
  #latest: AppRouters | undefined
  /** The whole path of the request there */
  #path = ''
  /** Where the latest router is mounted */
  #mountedOn = ''
  /** How many entries of `ctx.matched` are from routers before the latest one */
  #seen = 0
  #route: string | undefined
  #writingSince: number | undefined
  /** The errors that steps have recorded */
  readonly #failures: unknown[] = []
  #hasFailedWriting = false

  constructor(context: Context) {
    this.#context = context
    const routers = routersOf.get(context.app)
    if (routers) this.startIn(routers)
    // The request span reads its route after this
    whenAnswered(context.res, () => {
      const route = this.#route ?? this.#lookUp()
      if (route) setRoute(route)
    })
  }

  /** `koa-mount` says where, and takes that off the path right after this */
  mount(prefix: string) {
    const base = this.#base + prefix.replace(/\/$/, '')
    this.#mounts.push({ base, inside: this.#context.path.replace(prefix, '') || '/' })
  }

  /**
   * Everything that `koa-mount` has taken off the path right now. It puts the path back when the request goes on behind it.
   * What the app takes off by itself can be different in every request, so it is no part of a route.
   */
  get #base() {
    const { path } = this.#context
    while (this.#mounts.length && this.#mounts.at(-1)!.inside !== path) this.#mounts.pop()
    return this.#mounts.at(-1)?.base ?? ''
  }

  /** One of the functions that were added to this app starts */
  startIn(app: AppRouters) {
    const base = this.#mounts.length ? this.#base : ''
    if (app !== this.#latest) this.#apps.set(app, base)
    this.#latest = app
    this.#path = base + this.#context.path
  }

  /**
   * A router has found what matches, and calls none of it yet. A guard can still reject the request, which then counts for the route behind it.
   * Returns those entries, unless the router has no route for the request.
   */
  enter(router: Router) {
    const { matched = [], method } = this.#context
    const layers = matched.slice(this.#seen)
    this.#seen = matched.length
    this.#routers.push(router)
    this.#mountedOn = this.#base
    for (const [app, base] of this.#apps) app.remember({ router, base: this.#mountedOn }, base)
    const route = answering(router, method, layers)
    if (!route) return undefined
    this.reach(route)
    return layers
  }

  /**
   * The request gets to this route, whose pattern this returns.
   * A handler can call `next()`, and then the route behind it is the one that answers, unless there is an answer already.
   */
  reach(route: Layer) {
    const name = this.#nameOf(route)
    if (name !== this.#route && !(this.#route && this.#isAnswered)) this.#route = name
    return name
  }

  get #isAnswered() {
    const { body, status } = this.#context
    return (body !== undefined && body !== null) || status !== 404
  }

  /** A step has failed with this error */
  hasFailedWith(error: unknown) {
    return this.#failures.includes(error)
  }

  /** What an error of a step means depends on the answer */
  fail(end: EndFailed, error: unknown) {
    this.#failures.push(error)
    failWithResponse(this.#context.res, (status) => end(this.#isAborted(error) ? CALLER_LEFT : status))
  }

  /** Work that was given up because the caller left. Any other error is one of the app, also when nobody waits for the answer anymore. */
  #isAborted(error: unknown) {
    const { req, res } = this.#context
    if (!res.destroyed || res.writableFinished || !(error instanceof Error)) return false
    if (error === req.errored || this.#isFromConnection(error)) return true
    return error.name === 'AbortError' || (error as { code?: unknown }).code === 'ERR_STREAM_PREMATURE_CLOSE'
  }

  /** Koa makes the answer from `ctx.body` when all functions are done, which takes long for a large object */
  write<T>(respond: () => T): T {
    const startedAt = now()
    this.#writingSince = startedAt
    const result = respond()
    if (now() - startedAt >= NOTABLE_MS) this.#startWriting()?.end()
    return result
  }

  /** Koa answers with an error, or can no longer answer. It can tell the same error more than once. */
  answerError(error: unknown) {
    const { res } = this.#context
    // Koa reports a lost connection like an error of the app
    if (this.#isFromConnection(error) || (res.destroyed && res.errored !== error)) return
    contexts.with(this.#inside, () => {
      if (this.#writingSince === undefined) {
        // What no step has recorded is an error of Koa itself, such as a second `next()`. Koa makes a new one for `throw null`.
        const isRecorded = [error, failureOf(undefined)].some((known) => this.hasFailedWith(known))
        if (!isRecorded) setError(error)
        return
      }
      if (this.#hasFailedWriting) return
      this.#hasFailedWriting = true
      const step = this.#startWriting()
      const endedAt = now()
      this.fail((answeredWith) => {
        step?.end(error, endedAt, answeredWith)
        // The answer was on its way already, so its status does not say that the caller got only a part of it
        if (answeredWith === undefined) failEntry(error)
      }, error)
    })
  }

  /** An error of the app, such as a stream that broke, is what the answer was given up for, and closes the connection with it */
  #isFromConnection(error: unknown) {
    const { req, res } = this.#context
    return req.socket?.errored === error && res.errored !== error
  }

  #startWriting() {
    return startStep({
      name: 'write response',
      layer: 'request',
      native: 'ctx.body',
      notableMs: NOTABLE_MS,
      startedAt: this.#writingSince,
    })
  }

  #nameOf({ path }: Layer, base = this.#mountedOn) {
    return base && path === '/' ? base : `${base}${path}` || '/'
  }

  /** A guard that rejects a request can run before the router, which then never saw it */
  #lookUp() {
    const app = this.#latest
    if (!app) return undefined
    const { method, host } = this.#context
    for (const place of app.placesIn(this.#apps.get(app)!)) {
      const { router, base } = place
      const inside = pathIn(place, this.#path)
      if (inside === undefined || this.#routers.includes(router) || router.matchHost?.(host) === false)
        continue
      const route = answering(router, method, router.match(inside, method, host).path)
      if (route) return this.#nameOf(route, base)
    }
    return undefined
  }
}
