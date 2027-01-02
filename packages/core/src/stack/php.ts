import type { StackFrame } from '@vittas/contracts'

/** `LogicException: Out of stock in app/Services/Stock.php:28`, and the message can have more lines and the same words */
const THROWN_AT = /^.* in (?<file>(?:(?! in ).)+):(?<line>\d+)\r?\nStack trace:$/gm

/** `#0 app/Http/Controllers/OrderController.php(28): App\Services\Stock->take()`, which ends with `#9 {main}` */
const CALL =
  /^#\d+ (?:(?:\[internal function\]|(?<file>.+?)\((?<line>\d+)\)): (?<fn>[^\s(]+)|(?<main>\{main\})$)/gm

const VENDOR = /^(?:.*\/)?vendor\//

/** Where Laravel starts. It is in the folder of the app, but only calls the framework. */
const ENTRY = /(?:^|\/)(?:public\/index\.php|artisan)$/

/** Only the SDK leaves out the path of the machine */
const relativeFile = (file: string) =>
  file.startsWith('/')
    ? (/^.*\/((?:app|src|routes|resources)\/.+)$/.exec(file)?.[1] ?? file.split('/').slice(-2).join('/'))
    : file

/** Leaves out the namespace, because the file says it too */
const nameOf = (fn: string) => {
  if (fn.includes('{closure')) return '<anonymous>'
  const [owner = '', method] = fn.split(/->|::/)
  const name = owner.slice(owner.lastIndexOf('\\') + 1)
  return method ? `${name}.${method}` : name
}

type Place = { file: string; line: number }

const placeOf = (groups: Record<string, string> = {}): Place | null =>
  groups.file ? { file: groups.file, line: Number(groups.line) } : null

function frameOf(fn: string, place: Place | null): StackFrame[] {
  // Code of PHP itself, such as `array_map`, which calls a function of the app
  if (!place) return []
  const isLibrary = VENDOR.test(place.file)
  return [
    {
      fn: nameOf(fn),
      file: isLibrary ? place.file.replace(VENDOR, '') : relativeFile(place.file),
      line: place.line,
      inApp: !isLibrary && !ENTRY.test(place.file),
    },
  ]
}

/** PHP says that an exception of its own functions, such as `json_decode`, was thrown on the line that called it */
const isOfPhp = (thrown: Place | null, caller: Place | null) =>
  thrown !== null && thrown.file === caller?.file && thrown.line === caller.line

/**
 * PHP names a function next to the place that called it. The place inside it is one line above, which for the first
 * one is where the exception was thrown. PHP prints the exception that caused the others first.
 */
export function phpFrames(stacktrace: string): StackFrame[] {
  const starts = [...stacktrace.matchAll(THROWN_AT)]
  return starts.flatMap((thrown, index) => {
    let place = placeOf(thrown.groups)
    const section = stacktrace.slice(thrown.index, starts[index + 1]?.index)
    return [...section.matchAll(CALL)].flatMap(({ groups = {} }, call) => {
      const caller = placeOf(groups)
      const frames =
        call === 0 && isOfPhp(place, caller) ? [] : frameOf(groups.main ?? groups.fn ?? '', place)
      place = caller
      return frames
    })
  })
}
