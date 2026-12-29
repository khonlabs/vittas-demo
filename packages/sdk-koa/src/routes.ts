import { type App, type Layer, type Middleware, type Router, routerOf } from './koa'

/** A router, and the path that `koa-mount` takes off before it */
export type Place = { router: Router; base: string }

/** An app that makes a new router for every request must not fill the memory */
const MAX_FOUND = 100

/** The routers of an app */
export class AppRouters {
  readonly #added: Middleware[]
  /** `koa-mount` and `koa-compose` do not tell which routers are inside. The first request that gets to one does. */
  readonly #found: Place[] = []

  constructor(added: Middleware[]) {
    this.#added = added
  }

  get isEmpty() {
    return !this.#found.length && !this.#added.some(routerOf)
  }

  /** `base` is where the app itself is mounted */
  placesIn(base: string): Place[] {
    const added = this.#added.map(routerOf).filter((router) => router !== undefined)
    return [...this.#found, ...added.map((router) => ({ router, base }))]
  }

  /** A request to this app has got to this router */
  remember(place: Place, base: string) {
    const isAdded = place.base === base && this.#added.some((fn) => routerOf(fn) === place.router)
    const isKnown =
      isAdded || this.#found.some(({ router, base }) => router === place.router && base === place.base)
    if (!isKnown && this.#found.length < MAX_FOUND) this.#found.push(place)
  }
}

export const routersOf = new WeakMap<App, AppRouters>()

/** The route that answers when these are all entries that match the path */
export function answering({ exclusive, opts }: Router, method: string, layers: Layer[]) {
  const isRoute = ({ methods }: Layer) => methods.includes(method)
  if (!exclusive) return layers.find(isRoute)
  if (opts.exclusive !== 'specificity') return layers.findLast(isRoute)
  const routes = layers.filter(isRoute)
  const fewest = Math.min(...routes.map(({ paramNames }) => paramNames.length))
  return routes.find(({ paramNames }) => paramNames.length === fewest)
}

/** The path as the router in this place gets it */
export function pathIn({ router, base }: Place, path: string) {
  if (!`${path}/`.startsWith(`${base}/`)) return undefined
  return router.opts.routerPath ?? (path.slice(base.length) || '/')
}
