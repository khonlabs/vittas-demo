import { getRuntime, type RequestLayer } from './runtime'
import type { AnyFunction } from './wrap-function'

/** Names the Node.js community uses for functions that check permissions, and for functions that read or validate input */
const CONVENTIONS: [RegExp, RequestLayer][] = [
  [/auth|guard|permission|jwt|csrf|acl|rbac/i, 'guard'],
  [/^(?:require|ensure|verify|check|is|has|can|only|protect|restrict)(?=[A-Z_])/, 'guard'],
  [/valid|schema|parse|multer|sanitiz/i, 'pipe'],
]

/**
 * Frameworks that use the same kind of function for everything do not say which one checks permissions, so the name decides.
 * A wrong guess can be corrected with the `layers` option.
 */
export function layerOf(name: string, fallback: RequestLayer): RequestLayer {
  const declared = getRuntime()?.layers[name]
  return declared ?? CONVENTIONS.find(([pattern]) => pattern.test(name))?.[1] ?? fallback
}

/** The name that the app gave to a function, or an empty text. `meaningless` are names that libraries give to every function they return. */
export function nameOf({ name }: AnyFunction, meaningless: string[] = []) {
  // A class can have a static property with this name
  if (typeof name !== 'string') return ''
  const own = name.replace(/^bound /, '')
  return own === 'anonymous' || meaningless.includes(own) ? '' : own
}
