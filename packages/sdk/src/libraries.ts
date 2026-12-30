import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { IOREDIS } from './ioredis'
import { PG } from './pg'
import { safely } from './safely'
import type { AnyFunction } from './wrap-function'

/** A file of a package that says too little about its own work, so some of its methods are wrapped */
export type Library = {
  package: string
  /** The file that makes the class, because every way to load the package comes past it */
  file: string
  patch: (loaded: unknown) => void
}

const LIBRARIES = [...PG, ...IOREDIS]

/** Wherever it is installed, because it may be a dependency of another package */
const libraryAt = (path: string) =>
  LIBRARIES.find((library) =>
    path.replaceAll('\\', '/').endsWith(`/node_modules/${library.package}/${library.file}`),
  )

const patched = new WeakSet<object>()

function patch(path: string, loaded: object) {
  const library = patched.has(loaded) ? undefined : libraryAt(path)
  if (!library) return
  patched.add(loaded)
  library.patch(loaded)
}

/** What the packages call these files themselves. `pg-pool` can also have a number behind it, which is how Turbopack calls it. */
const NAMES = /^(?:\.\/(?:client|Command|Redis)|pg-pool(?:-.+)?)$/

type Loader = {
  prototype: { require: AnyFunction }
  _resolveFilename(id: string, parent: unknown): string
}

/**
 * Sees a library when it is loaded after the SDK has started, as TypeORM does with `pg`. With `import` only its own files are loaded this way,
 * and with pnpm the package that depends on it can be the only one that finds it, so the SDK looks at those files.
 * An app can call `require` many times for every request, as Next.js does, so anything else has to cost nothing.
 * Asking for the file of each one took longer than the rest of the SDK.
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

const requireOfApp = () => createRequire(mainFile())

/** The app calls the SDK after importing everything, so what is in the cache is patched too. Users then need neither `--require` nor a different import order. */
export function traceLibraries() {
  watchRequire()
  const app = requireOfApp()
  for (const path of Object.keys(app.cache)) if (libraryAt(path)) safely(() => patch(path, app(path)))
}

/**
 * Where another tool hooks into `import`, as OpenTelemetry and Sentry do, a package that is imported later never calls `require`. So this loads each one before.
 * It has to wait until the app has set up its own OpenTelemetry, which cannot measure a module that was loaded earlier.
 */
export function loadLibraries() {
  const app = requireOfApp()
  for (const name of new Set(LIBRARIES.map((library) => library.package)))
    try {
      app(name)
    } catch {
      // The app does not use it
    }
}
