/** Words in the names of things that nobody else may read, whatever comes before or after them, such as `DB_PASSWORD` or `x-api-key` */
const SECRET_WORD =
  /pass(?:word|wd|phrase)|pwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential/gi

/** The rest of a name, and the sign that a value comes next: `password: x`, `"apiKey":"x"`, `token=x` or `'token' => 'x'` */
const REST_OF_NAME = /(?<rest>[\w-]*)(?:\\*["'`]?\s*(?<sign>=>|[:=])\s*)?/y

/**
 * Text without a closing quote was cut, so it goes to the end. In `\"x\"`, which is JSON inside of other text, a quote
 * with more backslashes in front of it belongs to the value.
 */
const QUOTED = [
  ...['"', "'", '`'].map((quote) => `${quote}(?:[^${quote}\\\\]|\\\\[^])*${quote}?`),
  String.raw`(?<!\\)(?<quote>\\+["'])[^]*?(?:(?<!\\)\k<quote>|$)`,
].join('|')

/** Everything after `Cookie:` and `Authorization:` is one value, with spaces in it */
const HEADER_VALUE = new RegExp(`${QUOTED}|.*`, 'y')
const VALUE = new RegExp(String.raw`${QUOTED}|<Buffer [^>]*>?|(?:Bearer|Basic)\s+\S+|[^\s,;&)}\]]+`, 'iy')
/** `[ 'a' ]`, `{ a: 1 }`, and what the console writes before it for a class: `Map(1) {`, `[Object: null prototype] {` */
const OPENING = /(?:[\w$]+(?:\(\d+\))? )?(?:\[[\w: ]+\] )?(?=[[{])/y
const NESTING = new RegExp(String.raw`${QUOTED}|[[{]|[\]}]`, 'g')

/** What comes before the `@` of an address, such as `user:password`, `:password` or `token`. A password can have an `@` in it. */
const CREDENTIALS_IN_URL = /:\/\/([^\s/:@"'`]*:)?[^\s/"'`]*@/g

export const HIDDEN = '[Redacted]'

/** Where the match ends that starts at `index`. All patterns here are read once from left to right, so a long text takes no longer than its length. */
function endOfMatch(pattern: RegExp, text: string, index: number) {
  pattern.lastIndex = index
  return pattern.test(text) ? pattern.lastIndex : undefined
}

/** A list or an object can have others inside it */
function endOfNesting(text: string, start: number) {
  let depth = 0
  NESTING.lastIndex = start
  for (let part = NESTING.exec(text); part; part = NESTING.exec(text)) {
    if (part[0] === '[' || part[0] === '{') depth++
    else if (part[0] === ']' || part[0] === '}') depth--
    if (depth === 0) return NESTING.lastIndex
  }
  return text.length
}

function endOfValue(text: string, start: number, isHeader: boolean) {
  const opening = endOfMatch(OPENING, text, start)
  if (opening !== undefined) return endOfNesting(text, opening)
  return endOfMatch(isHeader ? HEADER_VALUE : VALUE, text, start) ?? start
}

/** `max_tokens: 512` counts something */
const isCount = (name: string, value: string) => /tokens$/i.test(name) && /^\d+$/.test(value)

/** Text that people wrote to a log for themselves. Finds what is named like a secret, and cannot know about the rest. */
export function hideSecrets(original: string) {
  const text = original.replace(CREDENTIALS_IN_URL, `://$1${HIDDEN}@`)
  let clean = ''
  let copied = 0
  SECRET_WORD.lastIndex = 0
  for (let word = SECRET_WORD.exec(text); word; word = SECRET_WORD.exec(text)) {
    REST_OF_NAME.lastIndex = SECRET_WORD.lastIndex
    const { rest, sign } = REST_OF_NAME.exec(text)!.groups!
    const start = REST_OF_NAME.lastIndex
    SECRET_WORD.lastIndex = start
    if (!sign) continue
    const name = word[0] + rest
    const end = endOfValue(text, start, sign === ':' && /authorization|cookie/i.test(name))
    if (end === start || isCount(name, text.slice(start, end))) continue
    clean += text.slice(copied, start) + HIDDEN
    copied = end
    SECRET_WORD.lastIndex = end
  }
  return clean + text.slice(copied)
}

/** Whether something with this name is a secret, whatever its value is */
export const isSecretName = (name: string) => name.search(SECRET_WORD) !== -1

/** Longer than this is a payload that someone printed whole */
export const MAX_TEXT_LENGTH = 8_192

/**
 * Without secrets, and not longer than `length`. The text is cut before it is cleaned, or a file of some megabytes would keep the app waiting.
 * It is cut later than where it ends, because hiding a long value moves up what comes after it.
 */
export const cleanText = (text: string, length = MAX_TEXT_LENGTH) =>
  hideSecrets(text.slice(0, length * 2)).slice(0, length)
