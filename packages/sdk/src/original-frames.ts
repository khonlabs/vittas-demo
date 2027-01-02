import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FRAME, MAX_STACK_LENGTH } from './error-text'
import { functionAround, nameBeforeBuild } from './function-around'
import { getRuntime } from './runtime'
import {
  findOriginals,
  isAtOrBefore,
  parse,
  type Part,
  partsOf,
  type Position,
  type Slices,
} from './source-map'
import { warn } from './warn'

/** `    at async place (/app/.next/server/chunks/x.js:1:330)`, also without the function */
const PLACE =
  /^\s*at (?<isAsync>async )?(?:(?<fn>.+?) \()?(?<file>(?:file:\/\/|[\\/]|[A-Za-z]:[\\/]).+?):(?<line>\d+):(?<column>\d+)\)?$/

/** An app can keep more of them than a stack is worth, and text of a caller can look like one */
const MAX_FRAMES = 200
const MAX_FRAME_LENGTH = 1_000

/** It is in memory while it is read. The map of a whole app with its libraries is far below this. */
const MAX_MAP_BYTES = 32_000_000
/** For each file. An app fails in far fewer places. */
const MAX_ORIGINS = 1_000
/** How long the app can be kept from its requests at a time */
const MAX_BLOCKING_MS = 3
/** Code is written in lines that people can read, so what is further to the right was made by a build */
const MAX_COLUMN = 500

/** Where code is in the source. Without a path, the bundler wrote it. */
type Origin = { path?: string; line: number; column: number; name?: string }

/** By place. The same places fail over and over, so the map itself, which can be large, is not kept. */
type Known = { changedAt: number; origins: Map<string, Origin | undefined> }

const files = new Map<string, Known>()

type Frame = Position & { file: string; isAsync: string; fn: string | undefined }

const keyOf = ({ line, column, fn = '' }: Frame) => `${line}:${column}:${fn}`

const LIBRARY = /[\\/]node_modules[\\/]/
/** Where `bun build --compile` keeps the code of the program */
const COMPILED = /^(?:\/\$bunfs|[A-Z]:[\\/]~BUN)[\\/]/

let hasWarned = false

/** Names that are new in each build make new issues, so this is worth a line in the log */
function warnOnce({ file, column }: Frame, problem: string) {
  if (hasWarned || (column < MAX_COLUMN && !COMPILED.test(file))) return
  hasWarned = true
  warn(
    `Errors can't say where in your code they happened, because ${file} has ${problem}. Build the app with source maps, and keep each .map file next to its .js file.`,
  )
}

/** Nothing when it is not there, or when the app may not look at it */
function statsOf(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}

/** Not every build makes source maps. While an app is developed, they change under the same name. */
function knownOrigins(frame: Frame) {
  const path = `${frame.file}.map`
  const { size, mtimeMs: changedAt } = statsOf(path) ?? {}
  if (!size || !changedAt) return warnOnce(frame, 'no source map')
  if (size > MAX_MAP_BYTES) return warnOnce(frame, 'a source map of more than 32 MB')
  const before = files.get(path)
  if (before?.changedAt === changedAt && before.origins.size < MAX_ORIGINS) return before.origins
  const origins: Known['origins'] = new Map()
  files.set(path, { changedAt, origins })
  return origins
}

/** Next.js comes with maps of its own, which say where the file was when Next.js itself was built, outside of the app */
const OF_NEXT = /^(?:\.\.\/)+(src\/(?:api|build|client|export|lib|server|shared)\/.+)$/

/** Nothing for an address on the web, or one that nobody can read */
function localPath(source: string, file: string) {
  try {
    return fileURLToPath(new URL(source, pathToFileURL(file)))
  } catch {
    return undefined
  }
}

/** The file that was built, and the folder that the framework of the app built it into */
type Built = { file: string; folder?: string }

/**
 * webpack writes `webpack://_N_E/./app/page.tsx`, from the folder of the app. Others say it from the file that was built.
 * Without a framework that knows the folder of the app, the path is the whole one, as the runtime writes it.
 */
function pathOf(source: string, { file, folder }: Built) {
  const [, bundler, inApp] = /^(webpack|turbopack):\/\/[^/]*\/(?:\[project\]\/)?(.+)$/.exec(source) ?? []
  const app = folder && dirname(folder)
  if (inApp) {
    const path = bundler === 'webpack' ? inApp.replace(/\?\w+$/, '') : decodeURI(inApp)
    const [, ofNext] = OF_NEXT.exec(path) ?? []
    if (ofNext && app && !existsSync(join(app, path))) return `node_modules/next/${ofNext}`
    return path.replace(/^(?:\.{1,2}\/)+/, '')
  }
  const path = localPath(source, file)
  if (!app || !path) return path
  // Code next to the app in a monorepo
  return relative(app, path)
    .split(sep)
    .join('/')
    .replace(/^(?:\.\.\/)+/, '')
}

/** What the bundler wrote itself, such as `webpack://_N_E/?6ce1`, is in no file of the app or of a library */
const isOfBundler = (source: string) => /\/\?[^/]*$|^webpack:\/\/[^/]*\/(?:webpack\/|external )/.test(source)
const BUNDLER_FOLDER = /(?:^|\/)\[turbopack\]\//

/** Next.js and Start name functions after where they are in their own code, so there the name always comes from the source */
const nameOf = ({ fn }: Frame, { folder }: Built, source: string[], line: number) =>
  folder ? functionAround(source, line) : fn && nameBeforeBuild(fn, source, line)

/** Where these places of one part come from */
function* learnPart(
  bytes: Buffer,
  part: Part,
  frames: Frame[],
  built: Built,
  origins: Known['origins'],
): Slices {
  const { offset, sources, contents, mappings } = part
  const inside = frames.map(({ line, column }) => ({
    line: line - offset.line,
    column: line === offset.line ? column - offset.column : column,
  }))
  const originals = yield* findOriginals(bytes, [mappings[0] + 1, mappings[1] - 1], inside)
  const texts = new Map<number, string[] | undefined>()
  const textOf = (source: number) => {
    const range = contents[source]
    if (!texts.has(source)) {
      const content = range && parse(bytes, range)
      texts.set(source, typeof content === 'string' ? content.split('\n') : undefined)
    }
    return texts.get(source)
  }
  for (const [index, original] of originals.entries()) {
    yield
    const source = original && sources[original.source]
    if (!source) continue
    const frame = frames[index]!
    const place = { line: original.line + 1, column: original.column + 1 }
    const path = isOfBundler(source) ? '' : pathOf(source, built)
    if (path === undefined) continue
    if (!path || BUNDLER_FOLDER.test(path)) origins.set(keyOf(frame), place)
    else {
      const text = textOf(original.source)
      const name = text && nameOf(frame, built, text, original.line)
      origins.set(keyOf(frame), { ...place, path, name })
    }
  }
}

/** Finds where these places of one built file come from */
function* learn(bytes: Buffer, frames: Frame[], built: Built, origins: Known['origins']): Slices {
  const parts = yield* partsOf(bytes)
  const partOf = (place: Position) => parts.findLast(({ offset }) => isAtOrBefore(offset, place))
  for (const [part, inside] of Map.groupBy(frames, partOf))
    if (part) yield* learnPart(bytes, part, inside, built, origins)
}

/** A server and a folder on it. Windows would sign in there, and it can be the server of a caller. */
const ON_OTHER_MACHINE = /^(?:file:)?[\\/]{2}[^\\/]/

/** Nothing for an address that is none, because text of a caller can look like a frame */
function fileOf(address: string) {
  if (ON_OTHER_MACHINE.test(address)) return undefined
  try {
    return resolve(address.startsWith('file:') ? fileURLToPath(address) : address)
  } catch {
    return undefined
  }
}

function readFrame(text: string, folder: string | undefined): Frame | undefined {
  if (text.length > MAX_FRAME_LENGTH) return undefined
  const { isAsync = '', fn, file: address, line, column } = PLACE.exec(text)?.groups ?? {}
  const file = address && fileOf(address)
  if (!file) return undefined
  if (folder ? !file.startsWith(folder + sep) : LIBRARY.test(file)) return undefined
  return { file, line: Number(line) - 1, column: Number(column) - 1, isAsync, fn }
}

/** The folder of the build, or nothing when any file can have been built. `null` when the framework has built nothing. */
function folderOfBuild() {
  const rules = getRuntime()?.rules
  return rules?.buildFolder ? (rules.buildFolder() ?? null) : undefined
}

type Unknown = { built: Built; origins: Known['origins']; frames: Map<string, Frame> }

/** The places in these stacks that nobody has looked up yet, by file */
function unknownIn(stacks: string[]) {
  const unknown = new Map<string, Unknown>()
  const folder = folderOfBuild()
  if (folder === null) return unknown
  for (const stack of stacks)
    for (const text of framesOf(stack)) {
      const frame = readFrame(text, folder)
      if (!frame) continue
      const { file } = frame
      const origins = unknown.get(file)?.origins ?? knownOrigins(frame)
      if (!origins || origins.has(keyOf(frame))) continue
      if (!unknown.has(file)) unknown.set(file, { built: { file, folder }, origins, frames: new Map() })
      unknown.get(file)!.frames.set(keyOf(frame), frame)
    }
  return unknown
}

const framesOf = (stack: string) =>
  stack
    .split('\n')
    .filter((line) => FRAME.test(line))
    .slice(0, MAX_FRAMES)

/** A map that cannot be read is not tried again for the same place */
function giveUp({ frames, origins }: Unknown) {
  for (const key of frames.keys()) if (!origins.has(key)) origins.set(key, undefined)
}

async function learnInSlices(stacks: string[]) {
  for (const [file, unknown] of unknownIn(stacks)) {
    try {
      const bytes = await readFile(`${file}.map`)
      const slices = learn(bytes, [...unknown.frames.values()], unknown.built, unknown.origins)
      let startedAt = performance.now()
      while (!slices.next().done) {
        if (performance.now() - startedAt < MAX_BLOCKING_MS) continue
        await new Promise((resolve) => setImmediate(resolve))
        startedAt = performance.now()
      }
    } catch {
      // Not a source map
    }
    giveUp(unknown)
  }
}

/** One after the other, so only one map is in memory */
let learning = Promise.resolve()

/** Looks up where the places in these stacks come from, while the app goes on. Nothing when all of them are known. */
export function learnOrigins(stacks: string[]) {
  if (unknownIn(stacks).size === 0) return undefined
  learning = learning.then(() => learnInSlices(stacks))
  return learning
}

/** The same for when the process ends and nothing else runs any more */
export function learnOriginsNow(stacks: string[]) {
  for (const [file, unknown] of unknownIn(stacks)) {
    const { built, origins, frames } = unknown
    try {
      const slices = learn(readFileSync(`${file}.map`), [...frames.values()], built, origins)
      while (!slices.next().done);
    } catch {
      // Not a source map
    }
    giveUp(unknown)
  }
}

function translate(text: string, folder: string | undefined) {
  const frame = readFrame(text, folder)
  const origin = frame && files.get(`${frame.file}.map`)?.origins.get(keyOf(frame))
  if (!origin) return text
  if (!origin.path) return []
  const name = origin.name ?? frame.fn
  const place = `${origin.path}:${origin.line}:${origin.column}`
  return `    at ${frame.isAsync}${name ? `${name} (${place})` : place}`
}

/**
 * A stack as it would be in the code that the app is written in, as far as that was looked up. A build puts many files into one,
 * and gives files and functions names that are new in the next build, so every deploy would make a new issue of the same error.
 */
export function originalStack(stack: string) {
  const folder = folderOfBuild()
  if (folder === null) return stack
  const markLibrary = getRuntime()?.rules?.markLibrary ?? ((frame: string) => frame)
  return stack
    .split('\n')
    .flatMap((line) => (FRAME.test(line) ? translate(line, folder) : line))
    .map((line) => (FRAME.test(line) ? markLibrary(line) : line))
    .join('\n')
    .slice(0, MAX_STACK_LENGTH)
}
