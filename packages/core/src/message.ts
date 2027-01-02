/** Words that say the quoted text next to them is code or a database name, not a value from the user. Java says `because "coupon" is null`. */
const NAMES_CODE =
  'argument|attribute|class|column|constraint|enum|evaluating|event|field|function|header|index|invoke|is null|method|module|option|package|parameter|property|reading|relation|role|schema|setting|table|type|variable'

const QUOTED = String.raw`(?:(?<!\w)'[^'\n]*'(?!\w)|"[^"\n]*")(?:\.{3})?`

const IPV4 = String.raw`\b\d{1,3}(?:\.\d{1,3}){3}`

const GROUPS = '[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}'

/** With a digit, because `Cafe::add` is a function */
const IPV6 = String.raw`(?<![\w:.])(?=[a-f:]*\d)(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:${GROUPS})?::(?:${GROUPS})?)`

/** The sign of a number, or a hyphen that an id starts with, but not one between two words */
const SIGN = String.raw`(?:(?<![\w-])-)?`

/**
 * The pieces a message is made of, more specific ones first. A piece takes all of its text and the next one starts
 * after it, so nothing is read twice. Apps send what their users typed, and megabytes of it must not stop a receiver.
 */
const PIECES = [
  String.raw`(?<email>(?<![\w.+-])[\w.+-]+@[\w-]+\.[\w.]+)`,
  String.raw`(?<query>\?(?<=\/[^\s?]*\?)[^\s"')\]]+)`,
  String.raw`(?<uuid>\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b)`,
  // Of a connection, as in `10.0.0.5:51234->10.0.3.11:5432`, our own port is another one every time. Node.js writes the
  // port right after an IPv6 address, as in `::1:5432`.
  `(?<ip>${[
    String.raw`(?:${IPV4}|${IPV6}\]?):\d+(?=->)`,
    String.raw`${IPV4}\b`,
    String.raw`${IPV6}(?=:\d{2,5}(?![\w:]))`,
    String.raw`${IPV6}(?![\w:])`,
  ].join('|')})`,
  // Otherwise the port says which service it is, which tells issues apart
  String.raw`(?<port>\d+\b(?<=(?:${IPV4}|${IPV6}\]?):\d+))`,
  String.raw`(?<date>\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b)`,
  String.raw`(?<num>${SIGN}\b\d+(?:[.,]\d+)*(?=[a-z]{0,2}\b))`,
  String.raw`(?<word>${SIGN}\w[\w-]*)`,
]

const QUOTES = [
  String.raw`(?<code>(?<=\b(?:${NAMES_CODE})\s)${QUOTED}|${QUOTED}(?=\s(?:${NAMES_CODE})\b))`,
  `(?<text>${QUOTED})`,
]

const PIECE = new RegExp([...QUOTES, ...PIECES].join('|'), 'gi')

/** Messages that are JSON, such as from Zod, put quotes around field names, which say where the mistake is */
const PIECE_OF_JSON = new RegExp(PIECES.join('|'), 'gi')
const JSON_START = /^\s*[[{]/

/** Names are shorter than this, and PostgreSQL even cuts them. What is longer came from outside, such as a token. */
const LONGEST_NAME = 64

/** Letters that don't follow each other in words, such as `fjhd` or `qj` */
const UNREADABLE = /(?!ngth|ghts)[^aeiouy]{4}|q[^u]|[jvz][^aeiouy]|x[^aeiouycpt]|[^aeiouybn]j|[^aeiouyn]x/

/** Ids are put together at random, and names are made of words */
function looksRandom(word: string) {
  if (word.length > LONGEST_NAME) return true
  const id = word.replace(/^[-_]+|[-_]+$/g, '')
  // A name can end in a single digit, such as utf8 or oauth2
  if (/\d/.test(id)) return !/^[a-z]+\d$/i.test(id)
  const prefix = /^[a-z]{2,8}_(?=.{5})/.exec(id)?.[0] ?? ''
  const letters = id.slice(prefix.length)
  if (!UNREADABLE.test(letters.toLowerCase())) return false
  if (/^[a-z]+$/.test(letters)) return prefix !== ''
  // The words of a name in camelCase are long. Random letters change between upper and lower case all the time.
  const words = letters.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []
  const isMixed = /[a-z]/.test(letters) && /[A-Z]/.test(letters)
  return (
    isMixed && words.length >= 3 && letters.length >= (prefix ? 5 : 8) && letters.length / words.length < 3
  )
}

/** What a piece is, or null when it is the same every time */
function kindOf(piece: string, name: string) {
  if (name === 'code' || name === 'port') return null
  if (name === 'word') return looksRandom(piece) ? 'id' : null
  return name
}

export type MessagePart = { text: string; kind: string | null }

/** Splits the message into fixed parts (kind is null) and parts that change every time without making it a different issue */
export function messageParts(message: string): MessagePart[] {
  const parts: MessagePart[] = []
  let end = 0
  for (const match of message.matchAll(JSON_START.test(message) ? PIECE_OF_JSON : PIECE)) {
    const [name] = Object.entries(match.groups!).find(([, value]) => value !== undefined)!
    const kind = kindOf(match[0], name)
    if (!kind) continue
    if (match.index > end) parts.push({ text: message.slice(end, match.index), kind: null })
    parts.push({ text: match[0], kind })
    end = match.index + match[0].length
  }
  if (end < message.length) parts.push({ text: message.slice(end), kind: null })
  return parts
}

/** The same issue gives the same message */
export const normalizeMessage = (message: string) =>
  messageParts(message)
    .map((part) => (part.kind ? `<${part.kind}>` : part.text))
    .join('')
