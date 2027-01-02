import { describeUrl } from './path'
import { HIDDEN, hideSecrets, MAX_TEXT_LENGTH } from './secrets'

/** Enough for the frames of an error and those of its causes */
export const MAX_STACK_LENGTH = 16_384

export const FRAME = /^\s+at /
const FIRST_FRAME = /\n[ \t]+at /

/** Where a database starts to repeat the row that it refused, or the statement with its values, or an ORM the values that it sent */
const VALUES_AFTER = new RegExp(
  [
    String.raw`\n[ \t]*\[?(?:detail|where|params|parameters)[ \t]*:`,
    // H2
    String.raw`; SQL statement:\n`,
    // Redis, for a command that it does not know
    `, with args beginning with:`,
    // ClickHouse
    `[:.] In scope |: while executing '?function `,
  ].join('|'),
  'i',
)

/** What databases, `JSON.parse` and Express write around a value that they refuse. The value itself can have any text in it, also a quote. */
const REFUSED_VALUES: [before: RegExp, after: string][] = [
  // JSON.parse of Node.js and of Bun, which show the text around the mistake
  [/Unexpected token (?='[^]{1,2}', (?:\.{3})?"[^]*is not valid JSON)/, ' is not valid JSON'],
  [/JSON Parse error: Unexpected identifier "/, '"'],
  // Express, for a parameter in the address with a wrong %
  [/Failed to decode param '/, "'"],
  // PostgreSQL
  [/invalid input (?:syntax|value) for [^:"\n]{1,130}: "/, '"'],
  [/malformed \w{1,30} literal: "/, '"'],
  [/\bKey \([^\n]{1,500}?\)=\(/, ')'],
  [/\bin tsquery: "/, '"'],
  [/out of range: "/, '"'],
  [/\bvalue "(?=[^"\n]{1,100}" is out of range)/, '" is out of range'],
  // MySQL
  [/Duplicate entry '/, "' for key"],
  [/Incorrect \w{1,30} value: '/, "' for "],
  [/Truncated incorrect \w{1,30} value: '/, "'"],
  [/syntax to use near '/, "' at line "],
  // SQL Server
  [/duplicate key value is \(/, ')'],
  [/converting the \w{1,30} value '/, "' to data type"],
  // MongoDB
  [/dup key: \{/, '}'],
  // H2
  [/(?:error converting|for column "[^\n]{1,200}?":|Cannot parse "[^"\n]{1,60}" constant) "/, '"'],
  [/key violation: "[^\n]{1,500}?\( \/\* /, ')"'],
  // ClickHouse
  [/(?:Cannot (?:parse|convert) string|Unknown element) '/, "' "],
  [/\(parsed just '/, "')"],
  [/\bValue (?=[^\n]{1,1000}? cannot be parsed as )/, ' cannot be parsed as '],
  // routing-controllers
  [/^Given parameter \S{1,100} is invalid\. Value \(/, ') cannot be parsed into '],
  [/Cannot (?:parse uuid|parse date here:|read floating point value here:) /, ': Cannot parse '],
]

/** Prisma writes the whole call into its errors, with every argument, and in development also the code around it */
const PRISMA_CALL = /(Invalid `[^`\n]{1,200}` invocation)(?: in\n[^\n]*|:)([^]*)/

/** What is wrong stands in a line of its own at the end. The lines of a call begin with a space, a bracket or a number. */
const withoutCall = (message: string) =>
  message
    .replace(PRISMA_CALL, (_, call: string, rest: string) =>
      [`${call}:`, ...rest.split('\n').filter((line) => /^[a-z`]/i.test(line))].join('\n'),
    )
    .trimStart()

/**
 * Such as the person who a mail server does not know. No error needs it to be understood. What has a version behind the
 * `@` is a package.
 */
const EMAIL = /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@(?!v?\d+\.\d)[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'`<>]*[^\s"'`<>.,:;)]/g

/** The HTTP clients name the address that they asked, with ids and keys in it */
function cleanAddress(found: string) {
  const url = describeUrl(found)?.url ?? HIDDEN
  return found.endsWith('/') ? url : url.replace(/\/$/, '')
}

function hideRefusedValue(text: string, [before, after]: (typeof REFUSED_VALUES)[number]) {
  const start = before.exec(text)
  if (!start) return text
  const from = start.index + start[0].length
  const to = text.lastIndexOf(after)
  // Without its end, the text was cut inside the value
  return `${text.slice(0, from)}?${to < from ? after[0] : text.slice(to)}`
}

/** The message of an error, without emails, ids in addresses and the values that databases and ORMs write into theirs */
export function cleanErrorMessage(message: string, length = MAX_TEXT_LENGTH) {
  const text = withoutCall(message).slice(0, length * 2)
  const values = text.search(VALUES_AFTER)
  const kept = values === -1 ? text : text.slice(0, values)
  // Secrets come first, because the end of `user:password@db.example.com` looks like an email
  return hideSecrets(REFUSED_VALUES.reduce(hideRefusedValue, kept).replace(URL_IN_TEXT, cleanAddress))
    .replace(EMAIL, '?')
    .slice(0, length)
}

/** The lines of a stack that say where in the code it was */
export const framesIn = (stack: string) => stack.split('\n').filter((line) => FRAME.test(line))

/** What is left of a text without lines that look like them, because whoever reads the stack could not tell which ones are real */
export const withoutFrames = (text: string) =>
  text
    .split('\n')
    .filter((line) => !FRAME.test(line))
    .join('\n')

/** A stack begins with the message of the error, and can have those of its causes further down */
export function cleanStack(stack: string) {
  const start = stack.search(FIRST_FRAME)
  const message = start === -1 ? stack : stack.slice(0, start)
  return [cleanErrorMessage(message), ...framesIn(stack.slice(message.length))]
    .join('\n')
    .slice(0, MAX_STACK_LENGTH)
}
