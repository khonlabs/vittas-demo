/** Fastify leaves on the error which part of the request it did not accept */
export const partOf = (error: unknown) =>
  error instanceof Error && 'validationContext' in error ? String(error.validationContext) : undefined

/** What went wrong with the input of the caller, for errors that can repeat it. Older versions of Fastify pass on the words of `JSON.parse`. */
function refusalOf(error: Error) {
  const part = partOf(error)
  if (part) return `The schema does not allow this ${part}`
  const isJson = error instanceof SyntaxError && 'statusCode' in error && error.statusCode === 400
  return isJson ? 'The body is not valid JSON' : undefined
}

/** An error can be inside another one, and that one inside itself */
const MAX_CAUSES = 5

type Fields = Error &
  Partial<Record<'code' | 'validation' | 'validationContext' | 'statusCode' | 'status', unknown>>

const replaced = new WeakMap<Error, Error>()

/**
 * The message of a validator or a parser often quotes what the caller sent. It is not sent for an answer with a 4xx,
 * but an app can answer a wrong input with a 500, or put the error inside one of its own. Then this stands in for it.
 */
export function withoutInput(thrown: unknown) {
  let error = thrown
  for (let depth = 0; error instanceof Error && depth < MAX_CAUSES; depth++) {
    const message = refusalOf(error)
    if (message) return standIn(error, message, thrown as Error)
    error = error.cause
  }
  return thrown
}

/** The same one each time, because an error that passes through several steps is recorded once */
function standIn(input: Error, message: string, thrown: Error) {
  const known = replaced.get(thrown)
  if (known) return known
  const { name, stack } = input
  const { code, validation, validationContext } = input as Fields
  const { statusCode, status } = thrown as Fields
  const error = Object.assign(new Error(message), {
    name,
    stack,
    code,
    validation,
    validationContext,
    statusCode,
    status,
  })
  replaced.set(thrown, error)
  return error
}
