/** Counted from 0, as in the map */
export type Position = { line: number; column: number }

export type Original = Position & { source: number }

/** From one byte of the file up to another */
type Range = [start: number, end: number]

/** What one part of a built file came from */
export type Part = {
  offset: Position
  sources: string[]
  /** The source files themselves, in the same order. Not every build puts them in. */
  contents: Range[]
  mappings: Range
}

/** Work that stops now and then, so whoever runs it can let the app go on */
export type Slices<T = void> = Generator<undefined, T>

/** About 0.1 ms of work */
const SLICE_BYTES = 32_768

const codeOf = (char: string) => char.charCodeAt(0)
const QUOTE = codeOf('"')
const BACKSLASH = codeOf('\\')
const SPACE = codeOf(' ')
const COMMA = codeOf(',')
const COLON = codeOf(':')
const OPENING = new Set([codeOf('{'), codeOf('[')])
const CLOSING = new Set([codeOf('}'), codeOf(']')])

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Uint8Array(256)
for (let value = 0; value < DIGITS.length; value++) VALUES[codeOf(DIGITS[value]!)] = value

const NEXT_LINE = codeOf(';')
const NEXT_SEGMENT = COMMA

/** Finds things in JSON and keeps nothing of it. A map has all the code of the app and its libraries, and `JSON.parse` would make texts of them all at once. */
class JsonReader {
  readonly #bytes: Buffer
  #at = 0
  #pauseAt = SLICE_BYTES

  constructor(bytes: Buffer) {
    this.#bytes = bytes
  }

  /** The next byte that says something */
  #peek() {
    while (this.#bytes[this.#at]! <= SPACE) this.#at++
    const byte = this.#bytes[this.#at]
    if (byte === undefined) throw new SyntaxError('The source map ends too early')
    return byte
  }

  /** Goes past one value, and says where it was */
  *skip(): Slices<Range> {
    this.#peek()
    const start = this.#at
    let depth = 0
    do {
      const byte = this.#peek()
      if (byte === QUOTE) yield* this.#skipText()
      else {
        this.#at++
        if (OPENING.has(byte)) depth++
        else if (CLOSING.has(byte)) depth--
        // The rest of a number or of `null`
        else while (this.#bytes[this.#at]! > COMMA && !CLOSING.has(this.#bytes[this.#at]!)) this.#at++
      }
    } while (depth > 0)
    return [start, this.#at]
  }

  *#skipText(): Slices {
    const bytes = this.#bytes
    let at = this.#at + 1
    while (bytes[at] !== QUOTE) {
      if (at >= bytes.length) throw new SyntaxError('The source map ends too early')
      at += bytes[at] === BACKSLASH ? 2 : 1
      if (at < this.#pauseAt) continue
      this.#pauseAt = at + SLICE_BYTES
      yield
    }
    this.#at = at + 1
  }

  #open() {
    if (!OPENING.has(this.#peek())) throw new SyntaxError('This is no source map')
    this.#at++
  }

  /** Goes on to the next item between two brackets */
  #next() {
    if (this.#peek() === COMMA) this.#at++
    else if (!CLOSING.has(this.#peek())) throw new SyntaxError('This is no source map')
  }

  *list(read: () => Slices): Slices {
    this.#open()
    while (!CLOSING.has(this.#peek())) {
      yield* read()
      this.#next()
    }
    this.#at++
  }

  *fields(read: (name: unknown) => Slices): Slices {
    this.#open()
    while (!CLOSING.has(this.#peek())) {
      const name = yield* this.value()
      if (this.#peek() !== COLON) throw new SyntaxError('This is no source map')
      this.#at++
      yield* read(name)
      this.#next()
    }
    this.#at++
  }

  *value(): Slices<unknown> {
    return parse(this.#bytes, yield* this.skip())
  }
}

/** One value of the file */
export const parse = (bytes: Buffer, [start, end]: Range): unknown =>
  JSON.parse(bytes.toString('utf8', start, end))

/** The parts of a source map. Turbopack puts one for each part of the built file into a list. */
export function* partsOf(bytes: Buffer): Slices<Part[]> {
  const reader = new JsonReader(bytes)

  function* readMap(offset: Position): Slices<Part[]> {
    const part: Part = { offset, sources: [], contents: [], mappings: [0, 0] }
    let root = ''
    let parts: Part[] | undefined
    yield* reader.fields(function* (name) {
      if (name === 'mappings') part.mappings = yield* reader.skip()
      else if (name === 'sources') part.sources = (yield* reader.value()) as string[]
      else if (name === 'sourceRoot') root = ((yield* reader.value()) ?? '') as string
      else if (name === 'sourcesContent')
        yield* reader.list(function* () {
          part.contents.push(yield* reader.skip())
        })
      else if (name === 'sections') {
        const sections: Part[] = (parts = [])
        yield* reader.list(function* () {
          const at = { line: 0, column: 0 }
          yield* reader.fields(function* (field) {
            if (field === 'offset') Object.assign(at, yield* reader.value())
            else if (field === 'map') sections.push(...(yield* readMap(at)))
            else yield* reader.skip()
          })
        })
      } else yield* reader.skip()
    })
    if (root) part.sources = part.sources.map((source) => `${root.replace(/\/$/, '')}/${source}`)
    return parts ?? [part]
  }

  return yield* readMap({ line: 0, column: 0 })
}

export const isAtOrBefore = (one: Position, other: Position) =>
  one.line < other.line || (one.line === other.line && one.column <= other.column)

/**
 * Where the code at these positions comes from, in the same order. Goes through the mappings once and keeps nothing but the answers.
 * `SourceMap` of Node.js makes an object for every mapping. That is ten times the size of the file, and enough to end a small app.
 */
export function* findOriginals(
  bytes: Buffer,
  [start, end]: Range,
  positions: Position[],
): Slices<(Original | undefined)[]> {
  const found: (Original | undefined)[] = positions.map(() => undefined)
  const left = positions.map((position, index) => ({ position, index }))
  left.sort((a, b) => a.position.line - b.position.line || a.position.column - b.position.column)
  // Column in the built file, then source, line and column of the original. A fifth one is the name of a variable.
  const fields = [0, 0, 0, 0, 0]
  let line = 0
  let last: Original | undefined
  let index = start
  let next = 0
  let pauseAt = start + SLICE_BYTES
  while (index < end && next < left.length) {
    if (index >= pauseAt) {
      pauseAt = index + SLICE_BYTES
      yield
    }
    const code = bytes[index]!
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
    for (; index < end; count++) {
      const first = bytes[index]
      if (first === NEXT_LINE || first === NEXT_SEGMENT) break
      let value = 0
      let shift = 0
      let digit: number
      do {
        digit = index < end ? VALUES[bytes[index]!]! : 0
        index++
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
