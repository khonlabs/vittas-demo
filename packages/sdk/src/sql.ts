type Syntax = { identifier: string; text: string; comment: string }
/** The text has no values, and the name is short, such as `SELECT orders` */
type Statement = { text: string; name: string }
/** `known` has the statements that the app sent before */
type Dialect = { tokens: RegExp; known: Map<string, Statement> }

/** PostgreSQL allows `_` between the digits */
const NUMBER = String.raw`\b(?:0x[\da-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)\b`

/** One RegExp for everything, read once from left to right, so quotes inside text are not misread */
const dialect = ({ identifier, text, comment }: Syntax): Dialect => ({
  tokens: new RegExp(`(?<kept>${identifier})|(?<comment>${comment})|${text}|${NUMBER}`, 'gi'),
  known: new Map(),
})

/** Text without a closing quote, because it was cut or mistyped, counts as a value to the end, also when it was cut after a backslash */
const STANDARD = dialect({
  identifier: String.raw`\$\d+|"(?:[^"]|"")*"`,
  text: String.raw`\be'(?:[^'\\]|\\(?:[\s\S]|$)|'')*(?:'|$)|'(?:[^']|'')*(?:'|$)|\$(?<tag>\w*)\$[\s\S]*?(?:\$\k<tag>\$|$)`,
  // A comment can have another one inside. A RegExp cannot count them, so then everything after it is left out as well.
  comment: String.raw`--[^\n]*|/\*(?:[^*/]|\*(?!/)|/(?!\*))*(?:\*/|[\s\S]*)`,
})

/** MySQL and MariaDB allow backslashes in text, and double quotes mean text, not a column name */
const MYSQL = dialect({
  identifier: '`[^`]*`',
  text: String.raw`'(?:[^'\\]|\\(?:[\s\S]|$)|'')*(?:'|$)|"(?:[^"\\]|\\(?:[\s\S]|$)|"")*(?:"|$)`,
  comment: String.raw`(?:--|#)[^\n]*|/\*[\s\S]*?(?:\*/|$)`,
})

const DIALECTS: Record<string, Dialect> = { mysql: MYSQL, mariadb: MYSQL }

/** Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway. */
const MAX_LENGTH = 16_384
/** Apps send the same few statements all the time, unless they write values into them. Such an app must not fill its memory here. */
const MAX_KNOWN = 500
const MAX_KNOWN_LENGTH = 4_096

/** Replaces every value in a query with `?`, leaving only its shape. Comments are removed because apps often put data in them. */
const withoutValues = (sql: string, tokens: RegExp) =>
  sql
    .slice(0, MAX_LENGTH)
    .replace(tokens, (token, ...match) => {
      const { kept, comment } = match.at(-1) as Record<string, string | undefined>
      if (kept !== undefined) return token
      return comment === undefined ? '?' : ' '
    })
    .replace(/\s+/g, ' ')
    .trim()

const OPERATION = /^\W*(\w+)/
/** `EXTRACT(HOUR FROM created_at)` uses the word FROM with a column name */
const FROM_IN_FUNCTION = /\b(?:extract|substring|trim|overlay)\s*\([^()]*\)/gi
const TABLE = /\b(?:from|into|update|join|table)\s+(?:only\s+|if\s+(?:not\s+)?exists\s+)?([\w."`]+)/i

function nameOf(sql: string) {
  const operation = OPERATION.exec(sql)?.[1]?.toUpperCase()
  const table = TABLE.exec(sql.replace(FROM_IN_FUNCTION, ''))?.[1]?.replace(/["`]/g, '').split('.').at(-1)
  return [operation, table].filter(Boolean).join(' ')
}

/** What people see of a statement. Reading one takes longer than the rest of its step, so the common ones are read once. */
export function describeSql(sql: string, system: string): Statement {
  const { tokens, known } = DIALECTS[system] ?? STANDARD
  const before = known.get(sql)
  if (before) return before
  const text = withoutValues(sql, tokens)
  const statement = { text, name: nameOf(text) }
  if (sql.length > MAX_KNOWN_LENGTH) return statement
  if (known.size === MAX_KNOWN) known.clear()
  known.set(sql, statement)
  return statement
}
