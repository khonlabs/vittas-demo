import { createHash } from 'node:crypto'
import type { Grouping, StackFrame } from '@vittas/contracts'
import { normalizeMessage } from './message'
import { isWithoutConnection } from './no-connection'
import type { Source } from './source'

/**
 * Goes up by one with every change that gives the same error another fingerprint. The worker then leads the new
 * fingerprint of each known error to the issue that it already has.
 */
export const GROUPING_METHOD = 1

export const shortHash = (parts: string[]) =>
  createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)

/** Longer messages usually have user data at the end */
const MAX_MESSAGE = 1_000

/**
 * Code shared by many parts, such as an HTTP client. Failing here does not say who has the problem. Of the words in
 * the second line only the folder right around a file counts, because whole apps can be below `core` or `platform`.
 */
const SHARED_CODE = new RegExp(
  [
    String.raw`(?:^|/)(?:libs?|utils?|common|shared|helpers?)(?:[/.]|$)`,
    String.raw`(?:^|/)(?:core|infra(?:structure)?|platform|clients?|http|db|database|support)(?:/[^/]+|\.\w+)?$`,
  ].join('|'),
  'i',
)

/** The same file before and after a build, including files whose names end with a hash of each build */
const sourceName = (file: string) =>
  file
    .replace(/^(?:src|dist|build)\//, '')
    .replace(/\.(?:[cm]?[jt]sx?|py)$/, '')
    .replace(/-(?=[\w-]{0,7}[A-Z0-9])[\w-]{8}$/, '')

/** What reading JSON fails with in each language: JavaScript, Go, Python, Java with Jackson and Gson, .NET and PHP */
const BROKEN_DATA = new RegExp(
  `^(?:${[
    String.raw`(?:json\.)?SyntaxError`,
    String.raw`(?:\w+\.)*JSONDecodeError`,
    String.raw`tools\.jackson\.core\.exc\.(?:StreamReadException|UnexpectedEndOfInputException)`,
    String.raw`com\.fasterxml\.jackson\.core\.(?:JsonParseException|io\.JsonEOFException)`,
    String.raw`com\.google\.gson\.(?:JsonSyntaxException|stream\.MalformedJsonException)`,
    String.raw`(?:System\.Text\.Json\.Json|Newtonsoft\.Json\.JsonReader)Exception`,
    'JsonException',
  ].join('|')})$`,
)

/** .NET has one type for text that is no JSON and for a value of another type than the app expects, which is one to fix */
const UNEXPECTED_VALUE = /^(?:The JSON value could not be converted|Could not convert) /

export type Failure = {
  type: string
  message: string
  stack: StackFrame[]
  /** The route that was running. Null when it happened outside a request. */
  route: string | null
}

/** What a function is called that has no name. Languages that know the function around it put that one in front. */
const NAMELESS = /\.?<anonymous>$/

/** A function that sets up an app has handlers next to each other, so its name does not say which of them failed */
const SETUP_VERBS = new Set(
  'main init setup register configure run start serve build mount map bootstrap install add attach'.split(
    ' ',
  ),
)
const SETUP_NOUNS = new Set(
  'routes route router routers server app application engine mux api handlers endpoints'.split(' '),
)

function setsUp(fn: string) {
  const name = fn.slice(fn.lastIndexOf('.') + 1)
  const words = name
    .split(/(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|_/)
    .map((word) => word.toLowerCase())
  return SETUP_VERBS.has(words[0]!) || SETUP_NOUNS.has(words.at(-1)!)
}

/**
 * An error of Go has no stack, so an app hands it to our SDK or to OpenTelemetry where it gives up. That is often one
 * function that writes the answer for every error of the app.
 */
const isHandedOver = (stack: StackFrame[]) =>
  stack
    .slice(
      0,
      stack.findIndex((frame) => frame.inApp),
    )
    .some(({ fn }) => fn.endsWith('.RecordError'))

/**
 * It happened in the topmost app function. For code that serves many others, follow the callers until one is found.
 * Line numbers and further callers are left out, so editing other code or calling from elsewhere is still the same issue.
 */
function placeOf(stack: StackFrame[]) {
  const [top, ...callers] = stack.filter((frame) => frame.inApp)
  if (!top) return { place: [], found: false }
  const named = [top, ...callers].filter(({ fn }) => fn !== '<anonymous>')
  // The function around a callback is in the same file. Any other one only called it, such as a middleware.
  const around = named.findIndex(({ file }) => file === top.file)
  if (around < 0) return { place: [`${top.fn} @ ${sourceName(top.file)}`], found: false }
  const place: string[] = []
  let passesOn = isHandedOver(stack)
  for (const { fn, file } of named.slice(around)) {
    const known = fn.replace(NAMELESS, '')
    const source = sourceName(file)
    const name = `${known} @ ${source}`
    if (!place.includes(name)) place.push(name)
    if (known !== fn && (passesOn || setsUp(known))) return { place, found: false }
    if (!passesOn && !SHARED_CODE.test(source)) return { place, found: true }
    passesOn = false
  }
  return { place, found: false }
}

/** What decides that it is the same issue. The UI shows it, so users can check the grouping themselves. */
export function groupingOf({ type, message, stack, route }: Failure): Grouping {
  const text = normalizeMessage(message.slice(0, MAX_MESSAGE))
  if (isWithoutConnection(message)) return { type, message: text, place: [], route: null }
  const { place, found } = placeOf(stack)
  const where = { place, route: found ? null : route }
  // The message depends on the data being read, so one place in the code gives endless messages
  const readsData = BROKEN_DATA.test(type) && !UNEXPECTED_VALUE.test(message) && (found || route !== null)
  return { type, message: readsData ? null : text, ...where }
}

/** The runtime of .NET fails with these by itself, in any function and always with the same words */
const RAISED_BY_DOTNET =
  /^System\.(?:NullReference|IndexOutOfRange|DivideByZero|InvalidCast|Overflow|ArrayTypeMismatch)Exception$/

/**
 * .NET moves a small function into the one that calls it when it runs often, and then leaves it out of stacks. So the
 * same error gets another place some time after every start. This is how it is grouped from then on. Null for an error
 * that this can't happen to, or whose words are too common to know it by them.
 */
export function groupingOnceInlined(failure: Failure): Grouping | null {
  const [top, ...callers] = failure.stack
  if (!top?.inApp || !/\.(?:cs|fs|vb)$/.test(top.file) || RAISED_BY_DOTNET.test(failure.type)) return null
  return groupingOf({ ...failure, stack: callers })
}

/**
 * Includes the service and the environment, because each one is deployed and fixed separately.
 * So an error that is known on staging is a new one when it reaches production.
 */
export const fingerprintOf = (
  { service, environment }: Pick<Source, 'service' | 'environment'>,
  { type, message, place, route }: Grouping,
) => shortHash([environment, service, type, message ?? '', ...place, route ?? ''])
