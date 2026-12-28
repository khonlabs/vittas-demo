import { SQL } from 'bun'
import { DrizzleQueryError } from 'drizzle-orm'
import { NotFoundError, UnsavableTextError } from './errors'

/* The names behind these codes are in https://www.postgresql.org/docs/current/errcodes-appendix.html */

const FOREIGN_KEY_VIOLATION = '23503'
const UNIQUE_VIOLATION = '23505'
/** A NUL in a text, and in a JSON value */
const UNSAVABLE_TEXT = ['22021', '22P05']

const codeOf = (error: Error) =>
  error instanceof DrizzleQueryError && error.cause instanceof SQL.PostgresError
    ? error.cause.errno
    : undefined

export const isDuplicate = (error: Error) => codeOf(error) === UNIQUE_VIOLATION

/** What a refused query means for whoever asked. Undefined when it is our own mistake. */
export function reasonOf(error: Error) {
  const code = codeOf(error)
  // What the new row belongs to was deleted a moment ago
  if (code === FOREIGN_KEY_VIOLATION) return new NotFoundError()
  if (UNSAVABLE_TEXT.includes(code!)) return new UnsavableTextError()
}
