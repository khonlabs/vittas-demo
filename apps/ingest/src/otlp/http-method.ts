import type { Layer } from '@vittas/semantics'
import type { Attributes } from './attributes'

export const METHOD = 'http.request.method'

/** The ones that OpenTelemetry knows */
const KNOWN = new Set([
  'CONNECT',
  'DELETE',
  'GET',
  'HEAD',
  'OPTIONS',
  'PATCH',
  'POST',
  'PUT',
  'QUERY',
  'TRACE',
])

/**
 * Anyone who calls an app can make up a method, and many servers take it. It would then be text of a stranger in Vittas,
 * and a route of its own for each one. OpenTelemetry has this name for all of them.
 */
export function knownMethod(method: string) {
  const upperCase = method.toUpperCase()
  return KNOWN.has(upperCase) ? upperCase : '_OTHER'
}

const replaceStart = (name: string, method: string) =>
  name === method || name.startsWith(`${method} `) ? knownMethod(method) + name.slice(method.length) : name

/** A handler without a name of its own is called after its request, such as `GET /orders`, and has no method next to it */
const HANDLER = /^(\S+) \//

/** The name of a step, which often starts with the method */
export function nameWithKnownMethod(
  name: string,
  { layer, native, attributes }: { layer: Layer; native: string; attributes: Attributes },
) {
  const method =
    attributes[METHOD] ??
    attributes['http.method'] ??
    (layer === 'handler' && native.endsWith('handler') ? HANDLER.exec(name)?.[1] : undefined)
  return method ? replaceStart(name, method) : name
}
