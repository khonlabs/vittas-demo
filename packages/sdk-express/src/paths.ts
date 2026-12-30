import {
  isRouteLayer,
  isRouter,
  type Key,
  type Layer,
  type Params,
  type Path,
  type RouteLayer,
  type Router,
} from './express'

const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

type Match = { path: string; params: Params }

/** The path belongs to the layer, but Express throws because a parameter in it cannot be decoded */
const UNREADABLE: Match = { path: '', params: {} }

/** What a layer finds in a path */
function matchOf(layer: Layer, path: string): Match | undefined {
  let match: ReturnType<Layer['match']>
  try {
    match = layer.match(path)
  } catch {
    return UNREADABLE
  }
  if (!match) return undefined
  return typeof match === 'object' ? match : { path: layer.path ?? '', params: layer.params ?? {} }
}

/** No app has a path with this in it. A parameter such as `:from` in `/:from-:to` would end at a sign, so it has only letters. */
export const PROBE = 'vittasprobe'

/** A path of which nothing more is known. It must not have a value in it, or every value would become a route of its own. */
const ANYTHING = '/*'

/** What path-to-regexp puts at the end when it turns the text of a path into a regular expression, for a path with more behind it */
const END_OF_TEXT = String.raw`(?=\/|$)`

/** Express 4 keeps the regular expression that it made from the path, and that one knows where each parameter is */
function patternFromExpression(expression: RegExp, keys: Key[], path: string) {
  if (!expression.source.includes(END_OF_TEXT)) return String(expression)
  if (!keys.length) return path
  const indices = new RegExp(expression.source, `${expression.flags}d`).exec(path)?.indices
  if (!indices) return ANYTHING
  let pattern = ''
  let end = 0
  for (const [position, { name }] of keys.entries()) {
    const place = indices[position + 1]
    // An optional parameter can be missing
    if (!place) continue
    pattern += path.slice(end, place[0]) + (typeof name === 'number' ? '*' : `:${name}`)
    end = place[1]
  }
  return pattern + path.slice(end)
}

type PlaceOfValue = readonly [start: number, end: number]

/** The places where a value can be in a path, most likely first. It can be several segments, as in `/*files`, or a part of one, as in `/:from-:to`. */
function* placesOf(value: string | string[], path: string): Generator<PlaceOfValue> {
  const values = [value].flat()
  const segments = path.split('/')
  let start = 0
  for (let first = 0; first + values.length <= segments.length; first++) {
    if (values.every((each, position) => decode(segments[first + position]!) === each))
      yield [start, start + segments.slice(first, first + values.length).join('/').length]
    start += segments[first]!.length + 1
  }
  for (const text of new Set([values.join('/'), encodeURIComponent(values.join('/'))]))
    for (let at = path.indexOf(text); at !== -1; at = path.indexOf(text, at + 1)) yield [at, at + text.length]
}

/**
 * Express 5 keeps no text and no expression before router 2.3, only a function that says what the parameters are.
 * So this tries another value in every place where the value of a parameter could be, and sees whether the parameter changes.
 */
export function patternFromValues(
  path: string,
  params: Params,
  paramsOf: (path: string) => Params | undefined,
) {
  const findPlace = (name: string, value: string | string[]) => {
    for (const [start, end] of placesOf(value, path)) {
      const other = paramsOf(path.slice(0, start) + PROBE + path.slice(end))
      if (String(other?.[name]) === PROBE) return [start, end] as const
    }
    return undefined
  }
  const names: { place: PlaceOfValue; name: string }[] = []
  for (const [name, value] of Object.entries(params)) {
    if (!value?.length) continue
    const place = findPlace(name, value)
    if (!place) return ANYTHING
    names.push({ place, name: Array.isArray(value) ? `*${name}` : `:${name}` })
  }
  // From the end, so that the places before it stay where they are
  return names
    .toSorted((a, b) => b.place[0] - a.place[0])
    .reduce((text, { place: [start, end], name }) => text.slice(0, start) + name + text.slice(end), path)
}

/** A path as text can end with a slash, and what comes after it begins with one */
const withoutEnd = (path: Path) => (typeof path === 'string' ? path.replace(/\/+$/, '') : String(path))

/** The name that router gives to its function for a path that the app wrote as a regular expression */
const EXPRESSION_MATCHER = 'regexpMatcher'

/** The path that a function or router was added on. `path` is the part of the address that it matched. */
export function patternOf(layer: Layer, path: string) {
  const { rawPath, regexp, keys, matchers } = layer
  if (typeof rawPath === 'string') return withoutEnd(rawPath)
  if (regexp) return patternFromExpression(regexp, keys ?? [], withoutEnd(path))
  const position = matchers?.findIndex((matches) => matches(path)) ?? -1
  if (rawPath) return withoutEnd((Array.isArray(rawPath) ? rawPath[position] : rawPath) ?? ANYTHING)
  if (matchers?.[position]?.name === EXPRESSION_MATCHER) return ANYTHING
  const params = matchOf(layer, path)?.params
  return params
    ? withoutEnd(patternFromValues(path, params, (other) => matchOf(layer, other)?.params))
    : ANYTHING
}

/** A route can have several paths. Express 5 can tell which of them matched. */
function choose(paths: string[], { matchers }: Layer, path: string) {
  const position = matchers?.findIndex((matches) => matches(path)) ?? -1
  return paths[position] ?? paths.join(', ')
}

const textsOf = (path: Path): string[] => (Array.isArray(path) ? path.flatMap(textsOf) : [String(path)])

/** `/orders` with `/` inside is the same place as `/orders` */
export function routeOf(layer: RouteLayer, prefix: string, path: string) {
  const texts = textsOf(layer.route.path)
  const own = texts.length === 1 ? texts[0]! : choose(texts, layer, path)
  return prefix && own === '/' ? prefix : prefix + own
}

/** Some callers send the whole address and not only the path, as they would to a proxy */
export const pathnameOf = (url: string) => /^(?:\w+:\/\/[^/?#]*)?([^?#]*)/.exec(url)![1] || '/'

function handles({ route: { methods } }: RouteLayer, method: string) {
  const name = method.toLowerCase()
  // A browser asks with OPTIONS before it uses any of the others, and `cors()` answers that in front of the routes
  return Boolean(methods._all || methods[name] || (name === 'head' && methods.get) || name === 'options')
}

/** Routers that are hidden in a function, such as the one of an app inside another, by the layer of that function */
const hidden = new WeakMap<Layer, Router>()

export const rememberRouter = (layer: Layer, router: Router) => void hidden.set(layer, router)

const routerIn = (layer: Layer) => (isRouter(layer.handle) ? layer.handle : hidden.get(layer))

type Search = {
  method: string
  /** Routes that did not want to answer */
  passed: Set<Layer>
  /** Where there is nothing. A router can be inside itself, and without this a long address would keep the app busy. */
  tried: Map<Router, Set<string>>
}

/** `route` is missing when the request was for something that is no route */
type Found = { route?: string }

/** Finds the route that a request was for, when something in front of it answered */
export function findRoute(router: Router, path: string, prefix: string, search: Search): Found | undefined {
  const tried = search.tried.get(router) ?? new Set()
  if (tried.has(path)) return undefined
  search.tried.set(router, tried.add(path))

  const elsewhere = path.replace(/^\/?[^/]*/, `/${PROBE}`)
  /** Whether something other than a route was added for this path, such as `/graphql` */
  let isTaken = false
  for (const layer of router.stack) {
    if (isRouteLayer(layer)) {
      if (search.passed.has(layer) || !handles(layer, search.method) || !matchOf(layer, path)) continue
      // A route that takes everything, such as `/*` at the end, says nothing about `/graphql`
      return isTaken && matchOf(layer, elsewhere) ? {} : { route: routeOf(layer, prefix, path) }
    }
    const match = matchOf(layer, path)
    if (!match || match === UNREADABLE) continue
    const inside = routerIn(layer)
    const rest = `/${path.slice(match.path.length).replace(/^\//, '')}`
    const found = inside && findRoute(inside, rest, prefix + patternOf(layer, match.path), search)
    if (found) return found
    isTaken ||= !matchOf(layer, elsewhere)
  }
  return undefined
}
