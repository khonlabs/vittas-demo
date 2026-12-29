import { warn } from './warn'

let warned = false

/** A mistake of the SDK, which people should tell us about. Once is enough. */
export function reportMistake(error: unknown) {
  if (warned) return
  // Before the warning, because the app can have a `console` that fails here again
  warned = true
  warn(`Could not measure a step. Your app keeps working as usual. Please report this: ${describe(error)}`)
}

/**
 * Runs work that only measures. The app has to go on as if the SDK were not there, so a mistake here costs one measurement,
 * and never throws into the app or takes the place of the app's own error.
 */
export function safely<T>(work: () => T): T | undefined {
  try {
    return work()
  } catch (error) {
    reportMistake(error)
    return undefined
  }
}

function describe(error: unknown) {
  try {
    return String((error as Error | undefined)?.stack ?? error)
  } catch {
    return 'unknown error'
  }
}
