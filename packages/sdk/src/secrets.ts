/** Names of things that nobody else may read, whatever comes before or after them, such as `DB_PASSWORD` or `x-api-key` */
const SECRET = String.raw`(?:pass(?:word|wd|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)`

const SECRET_NAME = new RegExp(SECRET, 'i')
/** `tokens: 512` counts something */
const COUNT = String.raw`(?![\w-]*tokens["']?\s*[:=]\s*\d+\b)`
/** `password: 'x'`, `"apiKey":"x"`, `token=x` and `Authorization: Bearer x` */
const SECRET_IN_TEXT = new RegExp(
  String.raw`\b${COUNT}([\w-]*${SECRET}[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|(?:Bearer|Basic)\s+\S+|[^\s,;&)}\]]+)`,
  'gi',
)
/** The password in an address, such as `postgres://user:password@db` */
const PASSWORD_IN_URL = /(\w+:\/\/[^\s:/@]*:)[^\s/@]+@/g

const HIDDEN = '[Redacted]'
/** An object can contain itself */
const MAX_DEPTH = 6

/** Text that people wrote to a log for themselves. Finds what is named like a secret, and cannot know about the rest. */
export const hideSecrets = (text: string) =>
  text.replace(PASSWORD_IN_URL, `$1${HIDDEN}@`).replace(SECRET_IN_TEXT, `$1${HIDDEN}`)

/** The same for a value with a name, and everything inside it. Numbers and booleans are never secrets. */
export function withoutSecrets(value: unknown, name = '', depth = 0): unknown {
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (SECRET_NAME.test(name)) return HIDDEN
  if (typeof value === 'string') return hideSecrets(value)
  if (typeof value !== 'object' || value === null) return value
  if (depth === MAX_DEPTH) return undefined
  if (Array.isArray(value)) return value.map((item) => withoutSecrets(item, '', depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withoutSecrets(item, key, depth + 1)]),
  )
}
