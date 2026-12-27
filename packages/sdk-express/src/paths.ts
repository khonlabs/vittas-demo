import type { Layer, Path, Route, Router } from './express'
import { isRouter } from './express'

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * The path that a router was added on, such as `/tenants/:tenant`. Before router 2.3 Express does not keep it,
 * so it is made from the path of the request, by putting the names of the parameters back in the place of their values.
 */
export function patternOf({ rawPath }: Layer, actual: string, params: Record<string, unknown> = {}) {
  if (typeof rawPath === 'string') return rawPath.replace(/\/+$/, '')
  const segments = actual.split('/')
  for (const [name, value] of Object.entries(params)) {
    const position = segments.findIndex((segment) => segment !== '' && decode(segment) === value)
    if (position > 0) segments[position] = `:${name}`
  }
  return segments.join('/')
}

/** A route can have several paths. Express 5 can tell which of them matched. */
function choose(paths: string[], { matchers }: Layer, url: string) {
  const position = matchers?.findIndex((matches) => matches(url)) ?? -1
  return paths[position] ?? paths.join(', ')
}

const textsOf = (path: Path): string[] => (Array.isArray(path) ? path.flatMap(textsOf) : [String(path)])

/** `/orders` with `/` inside is the same place as `/orders` */
export function routeOf(layer: Layer & { route: Route }, prefix: string, url: string) {
  const texts = textsOf(layer.route.path)
  const own = texts.length === 1 ? texts[0]! : choose(texts, layer, url)
  return prefix && own === '/' ? prefix : prefix + own
}

export const pathnameOf = (url: string) => url.split('?', 1)[0] || '/'

function handles({ methods }: Route, method: string) {
  const name = method.toLowerCase()
  return Boolean(methods._all || methods[name] || (name === 'head' && methods.get))
}

const hasRoute = (layer: Layer): layer is Layer & { route: Route } => layer.route !== undefined

/** The route that a request was for, when something in front of it answered. `passed` are routes that did not want to answer. */
export function findRoute(
  { stack }: Router,
  method: string,
  url: string,
  passed: Set<Route>,
  prefix = '',
): string | undefined {
  for (const layer of stack) {
    if (hasRoute(layer)) {
      const isNext = !passed.has(layer.route) && handles(layer.route, method) && layer.match(url)
      if (isNext) return routeOf(layer, prefix, url)
    } else if (isRouter(layer.handle)) {
      const match = layer.match(url)
      if (!match) continue
      const matched = (typeof match === 'object' ? match.path : layer.path) ?? ''
      const params = 'params' in Object(match) ? (match as Layer).params : layer.params
      const inside = `/${url.slice(matched.length).replace(/^\//, '')}`
      const found = findRoute(
        layer.handle,
        method,
        inside,
        passed,
        prefix + patternOf(layer, matched, params),
      )
      if (found) return found
    }
  }
  return undefined
}
