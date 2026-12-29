import type { FunctionMeta, Router } from './start'

/** The build of Start puts the real values here */
const FUNCTIONS = process.env.TSS_SERVER_FN_BASE ?? '/_serverFn/'
const BASE = process.env.TSS_ROUTER_BASEPATH ?? '/'

/**
 * The address of a server function has a hash in it, so its route says which one it is, such as `/_serverFn/server/orders/getOrder`.
 * The file is a part of it, because two files can have a function with the same name.
 */
export const functionRoute = ({ name, filename }: FunctionMeta) =>
  `${FUNCTIONS}${filename.replace(/^src\//, '').replace(/\.\w+$/, '')}/${name}`

/** The functions that were called so far, by the ID in their address */
const known = new Map<string, FunctionMeta>()

export const learnFunction = (meta: FunctionMeta) => void known.set(meta.id, meta)

/** For a call that never reached its function, such as one that a guard rejected */
export function routeOfFunctionAt(pathname: string) {
  if (!pathname.startsWith(FUNCTIONS)) return undefined
  const meta = known.get(pathname.slice(FUNCTIONS.length).split('/')[0]!)
  return meta && functionRoute(meta)
}

/** An index route has a slash at its end that is not in the address */
const nameOf = (fullPath: string) => fullPath.replace(/(?<=.)\/$/, '')

const find = (router: Router, pathname: string) => {
  const [, , found] = router.getMatchedRoutes(pathname)
  return found && nameOf(found.fullPath)
}

const withoutBase = (pathname: string) => {
  const base = BASE.replace(/\/$/, '')
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname
}

/**
 * Knows the routes for requests that were answered before the app made a router for them. Every router of the app has the same ones,
 * and each has the data of its request, which must not stay in memory.
 */
let latest: WeakRef<Router> | undefined

/** The route as the app wrote it, such as `/orders/$orderId`. An unknown address has none. */
export function routeOfPath(router: Router | undefined, pathname: string) {
  if (router) {
    latest = new WeakRef(router)
    return find(router, router.latestLocation.pathname)
  }
  const other = latest?.deref()
  return other && find(other, withoutBase(pathname))
}
