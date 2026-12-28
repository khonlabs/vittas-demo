import { safely } from './safely'

/** Waiting data has to arrive before the process ends, but the app still decides when it ends */
export function flushAtEnd(flush: () => Promise<void>, flushNow: () => void) {
  let isEnding = false
  // There is nothing left to do. Sending has to wait for `exit`, because it would give the process something to do again:
  // Node.js would say this once more after it, and the app would clean up twice.
  process.once('beforeExit', () => {
    isEnding = true
  })
  // After a crash, or when the app gives up with `process.exit(1)`, what it did last says why, so it is worth a short wait.
  // A server that was told to stop often calls `process.exit(0)` before its last requests have arrived.
  process.once('exit', (code) => {
    if (code !== 0 || isEnding) safely(flushNow)
  })
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    // Runs before other handlers, so it can see whether the app handles the signal. If not, end the process in place of the default we replaced.
    process.prependOnceListener(signal, async () => {
      isEnding = true
      const handledByApp = process.listenerCount(signal) > 0
      await flush()
      if (!handledByApp) process.kill(process.pid, signal)
    })
  }
}
