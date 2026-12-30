/** The parts of a source map that say where code came from */
export type SourceMap = { sources: string[]; sourcesContent?: (string | null)[]; mappings: string }

/** Counted from 0, as in the map */
export type Position = { line: number; column: number }

type Original = Position & { source: number }

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Uint8Array(128)
for (let value = 0; value < DIGITS.length; value++) VALUES[DIGITS.charCodeAt(value)] = value

const NEXT_LINE = ';'.charCodeAt(0)
const NEXT_SEGMENT = ','.charCodeAt(0)

export const isAtOrBefore = (one: Position, other: Position) =>
  one.line < other.line || (one.line === other.line && one.column <= other.column)

/**
 * Where the code at these positions comes from, in the same order. Goes through the mappings once and keeps nothing but the answers.
 * `SourceMap` of Node.js makes an object for every mapping. That is ten times the size of the file, and enough to end a small app.
 */
export function findOriginals(mappings: string, positions: Position[]): (Original | undefined)[] {
  const found: (Original | undefined)[] = positions.map(() => undefined)
  const left = positions.map((position, index) => ({ position, index }))
  left.sort((a, b) => a.position.line - b.position.line || a.position.column - b.position.column)
  // Column in the built file, then source, line and column of the original. A fifth one is the name of a variable.
  const fields = [0, 0, 0, 0, 0]
  let line = 0
  let last: Original | undefined
  let index = 0
  let next = 0
  while (index < mappings.length && next < left.length) {
    const code = mappings.charCodeAt(index)
    if (code === NEXT_LINE) {
      // What is left on this line has no mapping behind it
      for (; next < left.length && left[next]!.position.line === line; next++) found[left[next]!.index] = last
      line++
      fields[0] = 0
      last = undefined
      index++
      continue
    }
    if (code === NEXT_SEGMENT) {
      index++
      continue
    }
    let count = 0
    for (; index < mappings.length; count++) {
      const start = mappings.charCodeAt(index)
      if (start === NEXT_LINE || start === NEXT_SEGMENT) break
      let value = 0
      let shift = 0
      let digit: number
      do {
        digit = VALUES[mappings.charCodeAt(index++)] ?? 0
        value += (digit & 31) << shift
        shift += 5
      } while (digit & 32)
      if (count < fields.length) fields[count]! += value & 1 ? -(value >>> 1) : value >>> 1
    }
    const here = { line, column: fields[0]! }
    for (; next < left.length && !isAtOrBefore(here, left[next]!.position); next++)
      found[left[next]!.index] = last
    // Code with a single field was written by the build
    last = count > 1 ? { source: fields[1]!, line: fields[2]!, column: fields[3]! } : undefined
  }
  for (; next < left.length && left[next]!.position.line === line; next++) found[left[next]!.index] = last
  return found
}
