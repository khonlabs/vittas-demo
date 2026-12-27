import type { StackFrame } from '@vitthas/contracts'

/** V8's `at fn (file:line:col)` or `at file:line:col`. The alias in `[as x]` changes with the caller, so it is dropped. */
const FRAME = /^\s*at (?:async )?(?:(?<fn>.+?)(?: \[as [^\]]+\])? \()?(?<file>.+?):(?<line>\d+)(?::\d+)?\)?$/

const LIBRARY = /(?:^node:|^bun:|^internal\/|(?:^|[\\/])node_modules[\\/]|^native$|^<anonymous>$)/

/** Drops the machine's path, so different install locations give the same file name. Without a known code folder, keeps the last folder. */
const relativeFile = (file: string) =>
  /(?:.*[\\/])?((?:src|dist|build)[\\/].+)$/.exec(file)?.[1] ?? file.split(/[\\/]/).slice(-2).join('/')

export const javascriptFrames = (stacktrace: string): StackFrame[] =>
  stacktrace.split('\n').flatMap((line) => {
    const groups = FRAME.exec(line)?.groups
    if (!groups?.file) return []
    const inApp = !LIBRARY.test(groups.file)
    return {
      fn: groups.fn ?? '<anonymous>',
      file: inApp ? relativeFile(groups.file) : groups.file.replace(/^.*node_modules[\\/]/, ''),
      line: Number(groups.line),
      inApp,
    }
  })
