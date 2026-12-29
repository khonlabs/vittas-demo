import { invalidFields } from '@vittas/sdk'

/** Start throws an error whose message is the list of problems as JSON. Validators of the app keep the list next to their message. */
function problemsIn({ message }: { message: unknown }): unknown {
  if (typeof message !== 'string' || !message.startsWith('[')) return undefined
  try {
    return JSON.parse(message)
  } catch {
    return undefined
  }
}

/** The fields that a validator did not accept, such as `amount: Expected number`. Missing for every other error. */
export function invalidFieldsIn(error: unknown) {
  try {
    if (!(error instanceof Error)) return undefined
    const problems = problemsIn(error)
    return invalidFields((field) => (field === 'issues' && problems) || Reflect.get(error, field))
  } catch {
    // It is a Proxy, or has a getter that throws
    return undefined
  }
}

/** Says which fields were wrong, in place of an error whose message can quote what the caller sent */
export function invalidInput(fields: string, stack = '') {
  const error = new Error(`Invalid input at ${fields.replaceAll('\n', ', ')}`)
  return Object.assign(error, { name: 'InvalidInput', stack })
}
