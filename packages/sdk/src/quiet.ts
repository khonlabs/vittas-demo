let quiet = false

/** Whether what is being written to the log right now should not be sent */
export const isQuiet = () => quiet

/** Work that may write to the log of the app without the SDK sending it */
export function quietly<T>(work: () => T): T {
  const before = quiet
  quiet = true
  try {
    return work()
  } finally {
    quiet = before
  }
}
