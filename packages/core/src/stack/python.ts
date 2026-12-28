import type { StackFrame } from '@vittas/contracts'

/** `File "/srv/shop/orders/service.py", line 41, in OrderService.create`. In a group of exceptions, `|` comes before it. */
const FRAME = /^[\s|+]*File "(?<file>[^"]+)", line (?<line>\d+), in (?<name>.+)$/

/** What Python writes between two exceptions, when one was raised while the code dealt with the other */
const MEANWHILE = 'During handling of the above exception, another exception occurred:'
const CAUSED = 'The above exception was the direct cause of the following exception:'

/** Where Python keeps its own code, and what was installed */
const LIBRARIES = /(?:^|[\\/])(?:(?:site|dist)-packages[\\/]|(?=python3\.\d+t?[\\/]))/

/** What starts a tool, such as `/srv/shop/.venv/bin/uvicorn`, and the code that a compiled library was made from */
const NOT_WRITTEN_HERE = /(?:^|[\\/])[^\\/.]+$|\.pyx$/

/** Code without a file is in `<string>` or `<frozen runpy>`. */
const isLibrary = (file: string) =>
  file.startsWith('<') || LIBRARIES.test(file) || NOT_WRITTEN_HERE.test(file)

const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:)/

/** Drops the machine's path. The SDK has done so already, and knows better which folder the code starts in. */
const relativeFile = (file: string) =>
  ABSOLUTE.test(file)
    ? (/^.*[\\/]src[\\/](.+)$/.exec(file)?.[1] ?? file.split(/[\\/]/).slice(-2).join('/'))
    : file

/** Drops what is in front of the library, such as `/usr/local/lib/python3.14/site-packages/`. */
const libraryFile = (file: string) => file.split(LIBRARIES).at(-1) ?? file

/** A function that was made in another one, such as `make_app.<locals>.read`, has a name. These have none, so they count as the code around them. */
const NAMELESS = /(?:(?:\.<locals>)?(?:^|\.)<(?:lambda|listcomp|setcomp|dictcomp|genexpr)>)+$/

const nameOf = (name: string) => name.replace(NAMELESS, '').split('<locals>.').at(-1) || '<anonymous>'

function frameOf(line: string): StackFrame[] {
  const groups = FRAME.exec(line)?.groups
  if (!groups?.file || !groups.name) return []
  const inApp = !isLibrary(groups.file)
  return [
    {
      fn: nameOf(groups.name),
      file: inApp ? relativeFile(groups.file) : libraryFile(groups.file),
      line: Number(groups.line),
      inApp,
    },
  ]
}

/** Python writes the call that raised the exception last */
const framesOf = (section: string) => section.split('\n').flatMap(frameOf).toReversed()

/**
 * The exception that the app ended with comes last. Before it are the ones that caused it, which say where it
 * happened, and those that the code was dealing with, which may have nothing to do with it.
 */
export const pythonFrames = (stacktrace: string): StackFrame[] =>
  stacktrace
    .split(MEANWHILE)
    .toReversed()
    .flatMap((related) => related.split(CAUSED).flatMap(framesOf))
