import { NATIVE } from '@vittas/semantics'
import type { App, Route, Schemas } from './app'

const INPUTS = ['body', 'headers', 'params', 'query', 'cookie']

/** A schema can be on the route itself, or come from any number of guards and macros */
const schemasOf = ({ hooks }: Route, part: string) =>
  [hooks as Schemas, ...(hooks.standaloneValidator ?? [])].map((schemas) => schemas[part]).filter(Boolean)

type StandardSchema = { '~standard'?: { vendor?: string } }

/** Elysia accepts its own `t` and any library that follows Standard Schema, such as Zod */
function libraryOf(schema: unknown) {
  const vendor = (schema as StandardSchema)['~standard']?.vendor
  return vendor ? `${vendor} schema` : NATIVE.elysia.pipe
}

function describeCheck(route: Route, parts: string[]) {
  const checked = parts.filter((part) => schemasOf(route, part).length > 0)
  if (checked.length === 0) return undefined
  return {
    name: `validate ${checked.join(', ')}`,
    layer: 'pipe',
    native: libraryOf(schemasOf(route, checked[0]!)[0]),
  } as const
}

type Checks = {
  /** What Elysia checks before the guards */
  input: ReturnType<typeof describeCheck>
  /** What Elysia checks after the handler */
  answer: ReturnType<typeof describeCheck>
}

const known = new WeakMap<Route, Checks>()

export function checksOf(route: Route): Checks {
  let checks = known.get(route)
  if (!checks) {
    checks = { input: describeCheck(route, INPUTS), answer: describeCheck(route, ['response']) }
    known.set(route, checks)
  }
  return checks
}

/** The app that receives the requests, when this one is a plugin of it */
export function rootOf(app: App): App {
  const parent = app.getParent?.()
  return parent && parent !== app ? rootOf(parent) : app
}

/** Elysia takes a `.ws` route first when the caller asks for a connection, and answers `HEAD` with a `GET` route */
const methodsOf = ({ method, headers }: Request) => [
  ...(method === 'GET' && headers.get('upgrade')?.toLowerCase() === 'websocket' ? ['WS'] : []),
  method,
  ...(method === 'HEAD' ? ['GET'] : []),
  'ALL',
]

function decode(path: string) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** A route also answers with a slash more or less at the end, and is written without `%20` and the like */
function pathsOf(path: string, isStrict = false) {
  const paths = [path, decode(path)]
  return isStrict
    ? paths
    : [...paths, ...paths.map((each) => (each.endsWith('/') ? each.slice(0, -1) : `${each}/`))]
}

/** `:name` and `:name?` take the place of a part, and `*` that of the rest */
const PARAMETERS = /(\/?):([^/]+?)(\??)(?=\/|$)|\*$/g

const withoutLastSlash = (path: string) => path.replace(/\/$/, '')

/** Whether these parameters, put into the pattern of a route, give the path that they were read from */
function isPatternOf(pattern: string, path: string, params: Record<string, string>) {
  const filled = pattern.replaceAll(PARAMETERS, (part, slash = '', name = '*', optional = '') => {
    const value = params[name as string]
    if (value === undefined) return optional ? '' : part
    return `${slash}${value}`
  })
  // The router decodes parameters, but some versions leave `%2F` in them
  return withoutLastSlash(decode(filled)) === withoutLastSlash(decode(path))
}

/** The route behind the object that the router keeps for it */
const routesByStore = new WeakMap<object, Route>()

function findIn({ router, config }: App, method: string, path: string): Route | undefined {
  const { history } = router
  const index = router.static[path]?.[method]
  if (index !== undefined) return history[index]
  const isDynamic = config.aot === false
  const tree = isDynamic ? router.dynamic : router.http
  const found = tree.find(method, path)
  if (!found) return undefined
  const { store, params } = found
  const known = routesByStore.get(store)
  if (known) return known
  const route = isDynamic
    ? history.find(({ hooks }) => hooks === store.hooks)
    : history.find((each) => each.method === method && isPatternOf(each.path, path, params))
  if (route) routesByStore.set(store, route)
  return route
}

/**
 * A route with a constant answer has no function that could tell its path, and Elysia can fail before it calls one,
 * such as at a cookie with a wrong signature. So this asks the router in the same way as Elysia does.
 */
export function findRoute(app: App, request: Request): Route | undefined {
  const root = rootOf(app)
  const path = URL.parse(request.url)?.pathname
  if (!path) return undefined
  const paths = pathsOf(path, root.config.strictPath)
  for (const method of methodsOf(request)) {
    for (const each of paths) {
      const route = findIn(root, method, each)
      if (route) return route
    }
  }
  return undefined
}
