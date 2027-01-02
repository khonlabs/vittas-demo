import type { StackFrame } from '@vittas/contracts'

/** V8's `at fn (file:line:col)` or `at file:line:col`. Bun writes `at <parse> (:0)` for text that is not JSON, which is no file. */
const FRAME = /^\s*at (?:async )?(?:(?<fn>(?:(?! \().)+) \()?(?<file>.+?)(?<!\():(?<line>\d+)(?::\d+)?\)?$/

/** `Object.handler [as onRequest]` changes with the caller */
const ALIAS = / \[as [^[\]]+\]$/

/** V8 puts what a function without a name was called on in front, which for a handler of Fastify is `Object`, and calls that of a timer after the timer */
const NAMELESS = /\.(?:<anonymous>|_onTimeout|_onImmediate)$/

const LIBRARY = /(?:^node:|^bun:|^internal\/|(?:^|[\\/])node_modules[\\/]|^native$|^<anonymous>$)/

const ABSOLUTE = /^(?:[\\/]|[\w-]+:)/

/** How webpack names a file while the app is developed, as in `webpack-internal:///(rsc)/./app/page.tsx` */
const WEBPACK = /^webpack-internal:\/{3}(?:\([^)]*\)\/)?\.\//

/** `bun build --compile` puts an app into one file that has the name of the program, which says nothing about the code */
const COMPILED = /^(?:\/\$bunfs|[A-Z]:[\\/]~BUN)[\\/]root[\\/][^\\/]+(?<!\.[cm]?[jt]sx?)$/

/**
 * Drops the machine's path, so different install locations give the same file name. Without a known code folder, keeps the last folder.
 * An SDK that reads source maps already gives the path in the app, such as `app/orders/[id]/page.tsx`.
 */
function relativeFile(file: string) {
  if (COMPILED.test(file)) return '<compiled>'
  const inCodeFolder = /^(?:.*[\\/])?((?:src|dist|build)[\\/].+)$/.exec(file)?.[1]
  return inCodeFolder ?? (ABSOLUTE.test(file) ? file.split(/[\\/]/).slice(-2).join('/') : file)
}

function nameOf(fn = '<anonymous>') {
  const name = fn.replace(ALIAS, '')
  return NAMELESS.test(name) ? '<anonymous>' : name
}

export const javascriptFrames = (stacktrace: string): StackFrame[] =>
  stacktrace.split('\n').flatMap((line) => {
    const groups = FRAME.exec(line)?.groups
    if (!groups?.file) return []
    const inApp = !LIBRARY.test(groups.file)
    return {
      fn: nameOf(groups.fn),
      file: inApp
        ? relativeFile(groups.file.replace(WEBPACK, ''))
        : groups.file.replace(/^.*node_modules[\\/]/, ''),
      line: Number(groups.line),
      inApp,
    }
  })
