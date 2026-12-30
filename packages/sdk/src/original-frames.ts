import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { functionAround } from './function-around'
import { safely } from './safely'
import { findOriginals, isAtOrBefore, type Position, type SourceMap } from './source-map'

/** `    at async place (/app/.next/server/chunks/x.js:1:330)`, also without the function */
const FRAME =
  /^\s*at (?<isAsync>async )?(?:(?<fn>.+?) \()?(?<file>(?:file:\/\/|[\\/]|[A-Za-z]:[\\/]).+?):(?<line>\d+):(?<column>\d+)\)?$/

/** An app can keep more of them than a stack is worth, and text of a caller can look like one */
const MAX_FRAMES = 50
const MAX_FRAME_LENGTH = 1_000

/** Reading one blocks the app, about 5 ms for each MB. The ones that Next.js makes are far below this. */
const MAX_MAP_BYTES = 10_000_000
/** For each file. An app fails in far fewer places. */
const MAX_ORIGINS = 1_000

type Section = { offset: Position; map: SourceMap }

/** Turbopack puts one map for each part of the built file into a list */
const readSections = (path: string): Section[] => {
  const content = JSON.parse(readFileSync(path, 'utf8')) as SourceMap & { sections?: Section[] }
  return content.sections ?? [{ offset: { line: 0, column: 0 }, map: content }]
}

/** Where code is in the source. Without a path, the bundler wrote it. */
type Origin = { path?: string; line: number; column: number; name?: string }

/** By line and column. The same places fail over and over, so the map itself, which can be large, is not kept. */
type Known = { changedAt: number; origins: Map<string, Origin | undefined> }

const files = new Map<string, Known>()

/** Not every build makes source maps. While an app is developed, they change under the same name. */
function knownOrigins(path: string) {
  const { size, mtimeMs: changedAt } = statSync(path, { throwIfNoEntry: false }) ?? {}
  if (!size || !changedAt || size > MAX_MAP_BYTES) return undefined
  const before = files.get(path)
  if (before?.changedAt === changedAt && before.origins.size < MAX_ORIGINS) return before.origins
  const origins: Known['origins'] = new Map()
  files.set(path, { changedAt, origins })
  return origins
}

/** Next.js comes with maps of its own, which say where the file was when Next.js itself was built, outside of the app */
const OF_NEXT = /^(?:\.\.\/)+(src\/(?:api|build|client|export|lib|server|shared)\/.+)$/

/** webpack writes `webpack://_N_E/./app/page.tsx`, from the folder of the app. Others say it from the file that was built. */
function pathOf(source: string, builtFile: string, appFolder: string) {
  const [, bundler, inApp] = /^(webpack|turbopack):\/\/[^/]*\/(?:\[project\]\/)?(.+)$/.exec(source) ?? []
  if (inApp) {
    const path = bundler === 'webpack' ? inApp.replace(/\?\w+$/, '') : decodeURI(inApp)
    const [, ofNext] = OF_NEXT.exec(path) ?? []
    if (ofNext && !existsSync(join(appFolder, path))) return `node_modules/next/${ofNext}`
    return path.replace(/^(?:\.{1,2}\/)+/, '')
  }
  const path = relative(appFolder, fileURLToPath(new URL(source, pathToFileURL(builtFile))))
  // Code next to the app in a monorepo
  return path
    .split(sep)
    .join('/')
    .replace(/^(?:\.\.\/)+/, '')
}

/** What the bundler wrote itself, such as `webpack://_N_E/?6ce1`, is in no file of the app or of a library */
const isOfBundler = (source: string) => /\/\?[^/]*$|^webpack:\/\/[^/]*\/(?:webpack\/|external )/.test(source)
const BUNDLER_FOLDER = /(?:^|\/)\[turbopack\]\//

/** The built file, and the folder of the app */
type Folders = { file: string; app: string }

const keyOf = ({ line, column }: Position) => `${line}:${column}`

/** What to say about a place in the source. It throws for an address that nobody can read. */
function describe(
  source: string,
  content: string | null | undefined,
  { line, column }: Position,
  folders: Folders,
) {
  const place = { line: line + 1, column: column + 1 }
  const path = isOfBundler(source) ? undefined : pathOf(source, folders.file, folders.app)
  if (!path || BUNDLER_FOLDER.test(path)) return place
  return { ...place, path, name: content ? functionAround(content.split('\n'), line) : undefined }
}

/** Where these places of one part come from, in the same order */
function originsIn({ offset, map }: Section, places: Position[], folders: Folders) {
  const inside = places.map(({ line, column }) => ({
    line: line - offset.line,
    column: line === offset.line ? column - offset.column : column,
  }))
  return findOriginals(map.mappings, inside).map((original): Origin | undefined => {
    const source = original && map.sources[original.source]
    return source
      ? safely(() => describe(source, map.sourcesContent?.[original.source], original, folders))
      : undefined
  })
}

/** Finds where these places of one built file come from, unless they are known already */
function learn(file: string, places: Position[], build: string) {
  const path = `${file}.map`
  const origins = knownOrigins(path)
  const unknown = places.filter((place) => origins && !origins.has(keyOf(place)))
  if (!origins || unknown.length === 0) return
  // A map that cannot be read is not tried again for the same place
  for (const place of unknown) origins.set(keyOf(place), undefined)
  const sections = readSections(path)
  const sectionOf = (place: Position) => sections.findLast(({ offset }) => isAtOrBefore(offset, place))
  for (const [section, inside] of Map.groupBy(unknown, sectionOf)) {
    if (!section) continue
    const found = originsIn(section, inside, { file, app: dirname(build) })
    for (const [index, origin] of found.entries()) origins.set(keyOf(inside[index]!), origin)
  }
}

type Frame = Position & { file: string; isAsync: string; fn: string | undefined }

function readFrame(text: string, build: string): Frame | undefined {
  if (text.length > MAX_FRAME_LENGTH) return undefined
  const { isAsync = '', fn, file: address, line, column } = FRAME.exec(text)?.groups ?? {}
  if (!address) return undefined
  const file = resolve(address.startsWith('file:') ? fileURLToPath(address) : address)
  if (!file.startsWith(build + sep)) return undefined
  return { file, line: Number(line) - 1, column: Number(column) - 1, isAsync, fn }
}

function translate(text: string, frame: Frame | undefined) {
  const origin = frame && files.get(`${frame.file}.map`)?.origins.get(keyOf(frame))
  if (!origin) return text
  if (!origin.path) return []
  const name = origin.name ?? frame.fn
  const place = `${origin.path}:${origin.line}:${origin.column}`
  return `    at ${frame.isAsync}${name ? `${name} (${place})` : place}`
}

/**
 * The frames of a stack in the code that the app is written in. A build puts many files into one, and gives files and functions
 * names that are new in the next build, so every deploy would make a new issue of the same error.
 * `build` is the folder that the build was written to, inside the folder of the app.
 */
export function originalFrames(texts: string[], build: string) {
  const some = texts.slice(0, MAX_FRAMES)
  const frames = some.map((text) => safely(() => readFrame(text, build)))
  const inBuild = frames.filter((frame) => frame !== undefined)
  // Each map is read once for a whole stack, and one that cannot be read only costs its own frames
  for (const [file, places] of Map.groupBy(inBuild, (frame) => frame.file)) {
    try {
      learn(file, places, build)
    } catch {
      // Not a source map
    }
  }
  return some.flatMap((text, index) => translate(text, frames[index]))
}
