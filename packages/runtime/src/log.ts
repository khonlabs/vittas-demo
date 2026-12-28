type Fields = Record<string, unknown>
type Level = 'info' | 'warn' | 'error'

/** The message of a failed query has all of its SQL, which can be megabytes */
const TEXT_MAX = 4_000

const cutText = (_key: string, value: unknown) =>
  typeof value === 'string' && value.length > TEXT_MAX
    ? `${value.slice(0, TEXT_MAX)}… (${value.length} characters)`
    : value

/**
 * Libraries put the real reason in `cause`, such as what PostgreSQL said about a query.
 * Other fields stay out, because they can have values that people stored, such as `params` and `detail`.
 */
function describe(value: unknown): unknown {
  if (!(value instanceof Error)) return value
  const { name, message, code, errno, cause, stack }: Error & { code?: unknown; errno?: unknown } = value
  // Without the first lines, which are the message again
  const frames = /^ +at .*/ms.exec(stack ?? '')?.[0]
  return {
    name,
    message,
    code,
    errno,
    cause: cause instanceof Error ? describe(cause) : undefined,
    stack: frames,
  }
}

/** One JSON line per event, readable with `docker compose logs` and easy to forward to other tools */
export function createLogger(app: string) {
  const write =
    (level: Level) =>
    (message: string, fields: Fields = {}) => {
      const values = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, describe(value)]))
      console[level](
        JSON.stringify({ time: new Date().toISOString(), level, app, message, ...values }, cutText),
      )
    }
  return { info: write('info'), warn: write('warn'), error: write('error') }
}
export type Logger = ReturnType<typeof createLogger>
