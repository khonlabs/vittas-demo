import { invalidFields } from '@vittas/sdk'

type Issues = readonly object[]

/**
 * What a Standard Schema did not accept. Start throws an error whose message is the whole list, with what the caller sent in it.
 * This one takes its place, and what is sent about it are the fields and the rules in its `issues`.
 */
export class InvalidInput extends Error {
  override name = 'InvalidInput'
  readonly issues: Issues

  constructor(issues: Issues, stack = '') {
    super('Invalid input')
    // A schema may leave out the path of a problem with the whole input
    this.issues = issues.map((issue) => ({ path: [], ...issue }))
    this.stack = stack
  }
}

const isIssues = (value: unknown): value is Issues =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((each) => typeof each === 'object' && each !== null && 'message' in each)

/** A Standard Schema does not throw. It returns the list of problems, and Start makes an error from it. */
export function refusalIn(result: unknown) {
  const issues = (result as { issues?: unknown } | undefined)?.issues
  return isIssues(issues) ? new InvalidInput(issues) : undefined
}

function issuesInMessage({ message }: { message: unknown }) {
  if (typeof message !== 'string' || !message.startsWith('[')) return undefined
  try {
    const issues: unknown = JSON.parse(message)
    return isIssues(issues) ? issues : undefined
  } catch {
    return undefined
  }
}

/** The fields that a validator did not accept, such as `amount: Expected number`. Missing for every other error. */
export function invalidFieldsIn(error: unknown) {
  try {
    if (error instanceof InvalidInput) return invalidFields((field) => Reflect.get(error, field)) ?? ''
    return error instanceof Error ? invalidFields((field) => Reflect.get(error, field)) : undefined
  } catch {
    // It is a Proxy, or has a getter that throws
    return undefined
  }
}

/** The error that Start made from what a Standard Schema returned, without what the caller sent */
export function asInvalidInput(error: unknown) {
  try {
    if (!(error instanceof Error) || invalidFieldsIn(error) !== undefined) return undefined
    const issues = issuesInMessage(error)
    return issues && new InvalidInput(issues, error.stack)
  } catch {
    // It is a Proxy, or has a getter that throws
    return undefined
  }
}
