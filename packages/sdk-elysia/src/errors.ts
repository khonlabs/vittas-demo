import { type InvalidFileType, ParseError, ValidationError } from 'elysia'

type Schema = Record<string, unknown>
type Problem = {
  /** `/items/0/price` in Elysia's own schemas, or a list of keys in Standard Schema */
  path?: string | (PropertyKey | { key: PropertyKey })[]
  message?: string
  expected?: unknown
  code?: unknown
  type?: unknown
}

const keysOf = (path: Problem['path'] = []) =>
  typeof path === 'string'
    ? path.split('/').slice(1)
    : path.map((key) => String(typeof key === 'object' ? key.key : key))

/** Where schema libraries keep the fields of an object: Elysia, Zod and Valibot */
const FIELDS = ['properties', 'shape', 'entries']
/** Where they keep the schema inside a list or an optional value */
const INSIDE = ['items', 'element', 'item', 'innerType', 'wrapped']

const child = (schema: unknown, key: string) => (schema as Schema | undefined)?.[key]

function fieldOf(schema: unknown, key: string): unknown {
  for (const name of FIELDS) {
    const fields = child(schema, name)
    if (typeof fields === 'object' && fields !== null && Object.hasOwn(fields, key)) return child(fields, key)
  }
  return undefined
}

const insideOf = (schema: unknown) => INSIDE.map((name) => child(schema, name)).find(Boolean)

/** The keys of a map are data that the caller sent, so only names that the schema declares are kept. Others become `*`. */
function declaredPath(schema: unknown, keys: string[]) {
  let at = schema
  return keys.map((key) => {
    const field = fieldOf(at, key) ?? fieldOf(insideOf(at), key)
    at = field ?? insideOf(at)
    return field ? key : '*'
  })
}

/** Messages of Standard Schema libraries can be written by the app and contain the value, so only the rule itself is used */
function ruleOf(problem: Problem, isStandard: boolean) {
  if (!isStandard) return problem.message
  if (typeof problem.expected === 'string') return `Expected ${problem.expected}`
  return [problem.code, problem.type].find((rule) => typeof rule === 'string')
}

/** Older versions of Elysia throw this error but do not export its class, and importing it would stop the app */
const isInvalidFile = (error: unknown): error is InvalidFileType =>
  error instanceof Error && 'code' in error && error.code === 'INVALID_FILE_TYPE'

/** The first field that did not match and its rule, such as `body.amount: Expected number`. Without the value that was sent. */
export function invalidField(error: unknown): string | undefined {
  if (isInvalidFile(error)) return `${error.property}: Expected ${String(error.expected)}`
  if (!(error instanceof ValidationError)) return undefined
  const problem = (error.valueError ?? {}) as Problem
  const schema = child(error.validator, 'schema') ?? error.validator
  const field = [error.type, ...declaredPath(schema, keysOf(problem.path))].join('.')
  const rule = ruleOf(problem, Boolean(child(schema, '~standard')))
  return rule ? `${field}: ${rule}` : field
}

/** An error that says what was wrong, in place of one that says it with what the caller sent or got */
function rewrite(error: Error, message: string, name: { code: string } | { name: string }) {
  const rewritten = Object.assign(new Error(message), name)
  rewritten.stack = error.stack
  return rewritten
}

const unreadable = (error: Error) => rewrite(error, 'The body could not be read', { code: 'PARSE' })

function withoutValues(error: unknown) {
  // The parser of JSON quotes the body in its message. An error that a parser of the app threw has the words of the app.
  if (error instanceof ParseError && error.cause instanceof SyntaxError) return unreadable(error)
  if (!(error instanceof ValidationError)) return error
  if (isMismatch(error))
    return rewrite(error, `The answer does not match its schema at ${invalidField(error)}`, {
      name: 'InvalidResponse',
    })
  return rewrite(error, `The request does not match its schema at ${invalidField(error)}`, {
    code: error.code,
  })
}

/** An answer that does not match its own schema is a mistake in the app, although Elysia answers 422 as if the caller made it */
export const isMismatch = (error: unknown) => error instanceof ValidationError && error.type === 'response'

/** An error can pass several functions, and has to be the same one in each to count once */
const reported = new WeakMap<object, unknown>()

/** With `aot: false` Elysia throws the error of its JSON parser as it is, which then looks like one that the app can have thrown */
export const reportUnreadable = (error: SyntaxError) => void reported.set(error, unreadable(error))

/** What to send about an error. Those of Elysia have the whole body or answer in their message. */
export function reportOf(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  if (!reported.has(error)) reported.set(error, withoutValues(error))
  return reported.get(error)
}
