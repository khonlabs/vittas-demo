import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { IOREDIS } from './ioredis'
import { PG } from './pg'
import { safely } from './safely'
import type { AnyFunction } from './wrap-function'

/** A package that says too little about its own work, so some of its methods are wrapped */
export type Library = {
  id: string
  /** What `require` loads, inside the package */
  file: string
  patch: (loaded: unknown) => void
}

const LIBRARIES = [...PG, IOREDIS]

/** Wherever it is installed, because it may be a dependency of another package in a monorepo */
const libraryAt = (path: string) =>
  LIBRARIES.find(({ id, file }) => path.replaceAll('\\', '/').endsWith(`/node_modules/${id}/${file}`))

const patched = new WeakSet<object>()

function patch(path: string, loaded: object) {
  const library = patched.has(loaded) ? undefined : libraryAt(path)
  if (!library) return
  patched.add(loaded)
  library.patch(loaded)
}

/** Also with a number behind it, which is how Turbopack calls it, or with the path to it */
const NAMES = /(?:^|[\\/])(?:pg|ioredis)(?:$|[\\/-])/

type Loader = {
  prototype: { require: AnyFunction }
  _resolveFilename(id: string, parent: unknown): string
}

/**
 * Sees a library when the app loads it after the SDK has started, as TypeORM does with `pg`. An app can call `require` many times for every request,
 * as Next.js does, so anything else has to cost nothing. Asking for the file of each one took longer than the rest of the SDK.
 */
function watchRequire() {
  const { Module } = process.getBuiltinModule('node:module') as unknown as { Module: Loader }
  const { require } = Module.prototype
  Module.prototype.require = function (this: unknown, id: unknown, ...rest: unknown[]) {
    const loaded: unknown = Reflect.apply(require, this, [id, ...rest])
    if (typeof id === 'string' && NAMES.test(id) && loaded && !patched.has(loaded))
      safely(() => patch(Module._resolveFilename(id, this), loaded))
    return loaded
  }
}

/** Code that was given to `node -e`, or runs in a thread, has no file. What stands there can be an argument of the app. */
const mainFile = () => {
  const [, main = ''] = process.argv
  return isAbsolute(main) ? main : join(process.cwd(), 'index.js')
}

function reload(app: NodeJS.Require, id: string) {
  try {
    app(id)
  } catch {
    // The app does not use it
  }
}

const requireOfApp = () => createRequire(mainFile())

/**
 * A module is patched when it is `require`d, but the app calls the SDK after importing everything, so ask for the same modules from the cache again.
 * Users then need neither `--require` nor a different import order.
 */
export function traceLibraries() {
  watchRequire()
  const app = requireOfApp()
  for (const path of Object.keys(app.cache)) if (libraryAt(path)) reload(app, path)
}

/**
 * An app that uses `import()` later never calls `require`, so this loads each library before it.
 * It has to wait until the app has set up its own OpenTelemetry, which cannot measure a module that was loaded earlier.
 */
export function loadLibraries() {
  const app = requireOfApp()
  for (const { id } of LIBRARIES) reload(app, id)
}
