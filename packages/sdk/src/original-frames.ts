import { readFileSync } from 'node:fs'
import type { SourceMap, SourceMapPayload } from 'node:module'
import { dirname, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { functionAround } from './function-around'

/** `    at async place (/app/.next/server/chunks/x.js:1:330)`, also without the function */
const FRAME =
  /^\s*at (?<isAsync>async )?(?:(?<fn>.+?) \()?(?<file>(?:file:\/\/|[\\/]|[A-Za-z]:[\\/]).+?):(?<line>\d+):(?<column>\d+)\)?$/

/** Enough for the files that fail over and over. A map is several times the size of the code. */
const MAX_FILES = 10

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

const files = new Map<string, BuiltFile | undefined>()

function read(file: string) {
  try {
    return new BuiltFile(JSON.parse(readFileSync(`${file}.map`, 'utf8')))
  } catch {
    // Not every build makes them
    return undefined
  }
}

function builtFile(file: string) {
  if (files.has(file)) return files.get(file)
  const built = read(file)
  if (files.size === MAX_FILES) files.delete(files.keys().next().value!)
  files.set(file, built)
  return built
}

/** webpack writes `webpack://_N_E/./app/page.tsx`, from the folder of the app. Others say it from the file that was built. */
function pathOf(source: string, builtFile: string, appFolder: string) {
  const [, inApp] = /^(?:webpack|turbopack):\/\/[^/]*\/(?:\[project\]\/)?(.+)$/.exec(source) ?? []
  if (inApp) return decodeURI(inApp).replace(/^(?:\.{1,2}\/)+/, '')
  const path = relative(appFolder, fileURLToPath(new URL(source, pathToFileURL(builtFile))))
  // Code next to the app in a monorepo
  return path
    .split(sep)
    .join('/')
    .replace(/^(?:\.\.\/)+/, '')
}

function translate(frame: string, build: string) {
  const { isAsync = '', fn, file: address = '', line, column } = FRAME.exec(frame)?.groups ?? {}
  const file = address.startsWith('file:') ? fileURLToPath(address) : address
  const origin = file.startsWith(build)
    ? builtFile(file)?.originOf(Number(line) - 1, Number(column) - 1)
    : undefined
  if (!origin) return frame
  // What the bundler wrote itself, such as `webpack://_N_E/?6ce1`, is in no file
  if (/\/\?[^/]*$/.test(origin.source)) return []
  const name = origin.content ? functionAround(origin.content, origin.line) : fn
  const place = `${pathOf(origin.source, file, dirname(build))}:${origin.line + 1}:${origin.column + 1}`
  return `    at ${isAsync}${name ? `${name} (${place})` : place}`
}

/**
 * The frames of a stack in the code that the app is written in. A build puts many files into one, and gives files and functions
 * names that are new in the next build, so every deploy would make a new issue of the same error.
 * `build` is the folder that the build was written to, inside the folder of the app.
 */
export const originalFrames = (frames: string[], build: string) =>
  frames.flatMap((frame) => translate(frame, build))
