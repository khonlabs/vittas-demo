import { FW } from '@vittas/semantics'
import { shortHash } from './fingerprint'
import type { Span } from './span'

export type Route = { id: string; method: string; path: string }

const VARIABLE_SEGMENT = /^(?:\d+|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?=.*\d)[A-Za-z0-9_-]{16,})$/i

/** For frameworks that do not report the route, guess from the URL. Otherwise every id becomes its own route. */
const templatePath = (path: string) =>
  path
    .replace(/[?#].*$/, '')
    .split('/')
    .map((segment) => (VARIABLE_SEGMENT.test(segment) ? ':id' : segment))
    .join('/') || '/'

/** 404 and 405 without a route: nothing in the app has this address. Scanners try endless ones, so together they are one route. */
const UNMATCHED_STATUS = new Set(['404', '405'])
const UNMATCHED_PATH = '(no route)'

/** `/orders/%ZZ` is no address, so the framework refuses it before it looks for a route */
function isUnreadable(path: string) {
  try {
    decodeURI(path)
    return false
  } catch {
    return true
  }
}

/** An app without a router answers with one of these, or breaks */
const ANSWERS = /^(?:2\d\d|304|5(?!01)\d\d)$/

/**
 * Our SDKs send every route that they know. A guard in front of the router can reject or redirect any address,
 * so without a route only an answer says that there is something at this one.
 */
function isUnmatched(attributes: Span['attributes'], path: string) {
  const status = attributes['http.response.status_code'] ?? ''
  if (UNMATCHED_STATUS.has(status) || (status === '400' && isUnreadable(path))) return true
  return !!attributes[FW.name] && !ANSWERS.test(status)
}

const pathOf = (attributes: Span['attributes']) => {
  if (attributes['http.route']) return attributes['http.route']
  const path = attributes['url.path'] ?? '/'
  return isUnmatched(attributes, path) ? UNMATCHED_PATH : templatePath(path)
}

const nameOf = ({ attributes: a, layer, name }: Span): Omit<Route, 'id'> => {
  const operation = a['graphql.operation.name']
  const method = a['http.request.method']
  // Every GraphQL request has the same URL, so the operation is the route: `QUERY Feed`
  if (operation && layer !== 'job')
    return { method: (a['graphql.operation.type'] ?? 'query').toUpperCase(), path: operation }
  if (method && layer !== 'job') return { method: method.toUpperCase(), path: pathOf(a) }
  return { method: 'JOB', path: a['messaging.destination.name'] ?? name }
}

/** Every step of a request repeats its route. An emoji cut in half would make it text that no database takes. */
const short = (name: string) => name.slice(0, 256).toWellFormed()

/** A route is a method and path of one service. Its id stays the same across deploys. */
export function routeOf(entry: Span): Route {
  const name = nameOf(entry)
  const method = short(name.method)
  const path = short(name.path)
  return { id: shortHash([entry.service, method, path]), method, path }
}

export const routeLabel = ({ method, path }: Omit<Route, 'id'>) => `${method} ${path}`
