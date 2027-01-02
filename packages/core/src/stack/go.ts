import type { StackFrame } from '@vittas/contracts'

/** Go takes two lines for a call: the function with its package, then the file. */
const FRAME =
  /^(?:created by )?(?<name>\S+?)(?:\((?:\.\.\.|[^()]*)\))?(?: in goroutine \d+)?\n\t(?<file>\S.*\.(?:go|s)):(?<line>\d+)/gm

/** Modules that were downloaded have their version in the path, also when the build leaves out the machine's path */
const DOWNLOADED = /@v\d|\/vendor\//

/** Our SDK, which an app that keeps a copy of it has in a folder of its own */
const SDK = /^github\.com\/khonlabs\/vittas-poc\/sdks\/go\//

/** The first part of each package that comes with Go */
const STANDARD = new Set(
  `archive bufio builtin bytes cmp compress container context crypto database debug embed encoding errors expvar flag fmt
  go hash html image index internal io iter log maps math mime net os path plugin reflect regexp runtime slices sort
  strconv strings structs sync syscall testing text time unicode unique unsafe weak vendor panic`.split(
    /\s+/,
  ),
)

/** Of `github.com/acme/shop/orders.(*Service).Find.func1`, the package is up to the first dot after the last slash */
function split(name: string) {
  const dot = name.indexOf('.', name.lastIndexOf('/') + 1)
  return dot < 0 ? { module: '', fn: name } : { module: name.slice(0, dot), fn: name.slice(dot + 1) }
}

const NUMBERED = /^(?:func|gowrap|deferwrap)?\d+(?:-range\d+)?$/

/** The number of a function inside another one changes when code around it does. The body of a loop counts as its function. */
function withoutNumbers(fn: string) {
  const names = fn.replace(/-range\d+$/, '').split('.')
  const named = names.slice(0, names.findLastIndex((name) => !NUMBERED.test(name)) + 1)
  return (named.length < names.length ? [...named, '<anonymous>'] : names).join('.')
}

/** Hosts whose first two folders are the owner and the repository, which are the same for the whole app */
const REPOSITORY = /^(?:github\.com|gitlab\.com|bitbucket\.org)\/[^/]+\/[^/]+\/?/

/**
 * Go calls the package of a program `main` wherever it is. A repository with several programs has them in `cmd`, and
 * any other folder is where somebody put this copy of the code.
 */
const folderOf = (module: string, file: string, inApp: boolean) => {
  if (module === 'main') return /(?:^|\/)(cmd\/.+)\/[^/]+$/.exec(file)?.[1] ?? ''
  if (module === '') return file.split('/').slice(-2, -1).join('/')
  return inApp ? module.replace(REPOSITORY, '') : module
}

/** The last part of `github.com/go-chi/chi/v5` is a version, not a name */
const packageIn = (module: string) =>
  module
    .split('/')
    .filter((part) => !/^v\d+$/.test(part))
    .at(-1)

export const goFrames = (stacktrace: string): StackFrame[] =>
  [...stacktrace.matchAll(FRAME)].map(({ groups = {} }) => {
    const { name = '', file = '', line } = groups
    const { module, fn } = split(name)
    const isLibrary = DOWNLOADED.test(file) || SDK.test(module)
    const inApp = !isLibrary && !STANDARD.has((module || fn).split('/')[0] ?? '')
    const folder = folderOf(module, file, inApp)
    const base = file.slice(file.lastIndexOf('/') + 1)
    return {
      fn: [packageIn(module), withoutNumbers(fn)].filter(Boolean).join('.'),
      file: folder ? `${folder}/${base}` : base,
      line: Number(line),
      inApp,
    }
  })
