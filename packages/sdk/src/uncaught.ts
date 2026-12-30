import { trace } from '@opentelemetry/api'
import { FW } from '@vittas/semantics'
import { epochOf, now } from './clock'
import { contexts } from './contexts'
import { recordEscaped, stepThatThrew } from './failure'
import { getRuntime } from './runtime'
import { safely } from './safely'
import { keepEnclosing } from './step'

/** Some errors are reported twice, such as a rejection that becomes an exception */
const recorded = new WeakSet<object>()

/** An error that takes the whole app down. It goes under the request or job that started the work, which has often ended long before. */
export const recordUncaught = (error: unknown, name = 'App process') =>
  safely(() => {
    const runtime = getRuntime()
    if (!runtime) return
    if (typeof error === 'object' && error !== null) {
      if (recorded.has(error)) return
      recorded.add(error)
    }
    const active = contexts.active()
    keepEnclosing(active)
    // A job that nobody waits for fails outside its own context
    const step = stepThatThrew(error)
    const at = epochOf(now())
    const span = runtime.tracer.startSpan(
      name,
      {
        startTime: at,
        attributes: {
          [FW.name]: runtime.framework,
          [FW.layer]: 'provider',
          [FW.native]: 'process',
          [FW.uncaught]: true,
        },
      },
      step ? trace.setSpanContext(active, step) : active,
    )
    recordEscaped(span, error)
    span.end(at)
  })

/**
 * Bun ends the process after a rejection that nobody handles without telling `uncaughtExceptionMonitor`.
 * Listening keeps the process alive, so step aside and let Bun find the same rejection again.
 */
function watchRejections() {
  const event = 'unhandledRejection'
  const watch = (reason: unknown) => {
    // The app has its own way to handle these. Next.js puts one listener in front of all others, and only `listeners` still tells them apart.
    if (process.listeners(event).length > 1) return
    recordUncaught(reason)
    process.off(event, watch)
    void Promise.reject(reason)
    // Bun can be told to go on after a rejection
    setImmediate(() => process.on(event, watch)).unref()
  }
  process.on(event, watch)
}

/** Only looks at errors that nobody caught. What happens next is up to the app and the runtime, as without the SDK. */
export function watchUncaught() {
  process.on('uncaughtExceptionMonitor', (error) => recordUncaught(error))
  if (process.versions.bun) watchRejections()
}
