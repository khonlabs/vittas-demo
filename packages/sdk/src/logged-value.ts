import { cleanText, HIDDEN, isSecretName } from './secrets'

/** About what a value takes besides its text, so that a list of a million numbers ends as well */
const VALUE_LENGTH = 8
/** An object can contain itself */
const MAX_DEPTH = 6

/**
 * What an app logged next to a message, without secrets. Numbers and booleans are never secrets.
 * One line can have a whole order in it, so what comes after about `maxLength` characters is left out.
 * `cleanString` can take more than secrets out of every text.
 */
export function cleanLogged(logged: unknown, maxLength: number, cleanString = cleanText) {
  let left = maxLength
  const clean = (value: unknown, name: string, depth: number): unknown => {
    left -= name.length + VALUE_LENGTH
    if (typeof value === 'number' || typeof value === 'boolean') return value
    if (isSecretName(name)) return HIDDEN
    if (typeof value === 'string') {
      const text = cleanString(value, Math.max(left, 0))
      left -= text.length
      return text
    }
    if (typeof value !== 'object' || value === null) return value
    if (depth === MAX_DEPTH) return undefined
    if (Array.isArray(value)) return [...cleanEach(value.entries(), () => '', depth)].map(([, item]) => item)
    return Object.fromEntries(cleanEach(Object.entries(value), (key) => key, depth))
  }
  function* cleanEach<Key>(entries: Iterable<[Key, unknown]>, nameOf: (key: Key) => string, depth: number) {
    for (const [key, value] of entries) {
      if (left <= 0) return
      yield [key, clean(value, nameOf(key), depth + 1)] as const
    }
  }
  const value = clean(logged, '', 0)
  return { value, length: maxLength - left }
}
