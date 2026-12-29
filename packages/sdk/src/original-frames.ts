import { existsSync, readFileSync, statSync } from 'node:fs'
import type { SourceMap, SourceMapPayload } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { functionAround } from './function-around'
import { safely } from './safely'

/** `    at async place (/app/.next/server/chunks/x.js:1:330)`, also without the function */
const FRAME =
  /^\s*at (?<isAsync>async )?(?:(?<fn>.+?) \()?(?<file>(?:file:\/\/|[\\/]|[A-Za-z]:[\\/]).+?):(?<line>\d+):(?<column>\d+)\)?$/

/** An app can keep more of them than a stack is worth, and text of a caller can look like one */
const MAX_FRAMES = 50
const MAX_FRAME_LENGTH = 1_000

/** Reading one blocks the app, about 12 ms for each MB. The ones that Next.js makes are far below this. */
const MAX_MAP_BYTES = 10_000_000
/** For all together, because they take up to four times as much memory once they are read */
const MAX_KEPT_BYTES = 20_000_000

type Section = { offset: { line: number; column: number }; map: SourceMapPayload }

/** The source maps of one file that was built. Turbopack puts one for each part of it into a list, and only the ones that are needed are read. */
class BuiltFile {
  readonly #sections: Section[]
  readonly #maps = new Map<Section, SourceMap>()

  constructor(content: SourceMapPayload & { sections?: Section[] }) {
    this.#sections = content.sections ?? [{ offset: { line: 0, column: 0 }, map: content }]
  }

  /** Where the code at this position comes from. Everything is counted from 0. */
  originOf(line: number, column: number) {
    const section = this.#sections.findLast(
      ({ offset }) => offset.line < line || (offset.line === line && offset.column <= column),
    )
    if (!section) return undefined
    const { offset, map } = section
    const { SourceMap } = process.getBuiltinModule('node:module')
    const reader = this.#maps.get(section) ?? new SourceMap(map)
    this.#maps.set(section, reader)
    const entry = reader.findEntry(line - offset.line, line === offset.line ? column - offset.column : column)
    if (!('originalSource' in entry) || !entry.originalSource) return undefined
    const { originalSource: source, originalLine, originalColumn } = entry
    return {
      source,
      line: originalLine,
      column: originalColumn,
      content: map.sourcesContent?.[map.sources.indexOf(source)]?.split('\n'),
    }
  }
}

type Known = {
  built: BuiltFile | undefined
  size: number
  changedAt: number
  /** By line and column. The same places fail over and over, and there are only as many as the code has. */
  origins: Map<string, Origin | undefined>
}

/** The one that was used last is at the end */
const files = new Map<string, Known>()

function read(path: string, size: number) {
  let kept = size
  for (const known of files.values()) kept += known.size
  for (const [oldest, known] of files) {
    if (kept <= MAX_KEPT_BYTES) break
    files.delete(oldest)
    kept -= known.size
  }
  try {
    return new BuiltFile(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    // Not a source map
    return undefined
  }
}

/** Not every build makes source maps. While an app is developed, they change under the same name. */
function knownFile(file: string) {
  const path = `${file}.map`
  const { size, mtimeMs: changedAt } = statSync(path, { throwIfNoEntry: false }) ?? {}
  if (!size || !changedAt || size > MAX_MAP_BYTES) return undefined
  const before = files.get(path)
  files.delete(path)
  const known =
    before?.changedAt === changedAt
      ? before
      : { built: read(path, size), size, changedAt, origins: new Map<string, Origin | undefined>() }
  files.set(path, known)
  return known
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

/** Where code is in the source. Without a path, the bundler wrote it. */
type Origin = { path?: string; line: number; column: number; name?: string }

function describe(built: BuiltFile, file: string, line: number, column: number, build: string) {
  const origin = built.originOf(line, column)
  if (!origin) return undefined
  const place = { line: origin.line + 1, column: origin.column + 1 }
  const path = isOfBundler(origin.source) ? undefined : pathOf(origin.source, file, dirname(build))
  if (!path || BUNDLER_FOLDER.test(path)) return place
  return { ...place, path, name: origin.content && functionAround(origin.content, origin.line) }
}

function originIn(file: string, line: string, column: string, build: string): Origin | undefined {
  const known = knownFile(file)
  if (!known?.built) return undefined
  const position = `${line}:${column}`
  if (!known.origins.has(position))
    known.origins.set(position, describe(known.built, file, Number(line) - 1, Number(column) - 1, build))
  return known.origins.get(position)
}

function translate(frame: string, build: string) {
  if (frame.length > MAX_FRAME_LENGTH) return frame
  const { isAsync = '', fn, file: address = '', line = '', column = '' } = FRAME.exec(frame)?.groups ?? {}
  const file = address && resolve(address.startsWith('file:') ? fileURLToPath(address) : address)
  const origin = file.startsWith(build + sep) ? originIn(file, line, column, build) : undefined
  if (!origin) return frame
  if (!origin.path) return []
  const name = origin.name ?? fn
  const place = `${origin.path}:${origin.line}:${origin.column}`
  return `    at ${isAsync}${name ? `${name} (${place})` : place}`
}

/**
 * The frames of a stack in the code that the app is written in. A build puts many files into one, and gives files and functions
 * names that are new in the next build, so every deploy would make a new issue of the same error.
 * `build` is the folder that the build was written to, inside the folder of the app.
 */
export const originalFrames = (frames: string[], build: string) =>
  // One map that cannot be read only costs its own frame
  frames.slice(0, MAX_FRAMES).flatMap((frame) => safely(() => translate(frame, build)) ?? frame)
