import { safely, startStep, type Step } from '@vittas/sdk'

type Method = (...args: unknown[]) => unknown
export type Iterating = { next: Method; return?: Method }

export const isIterating = (answer: unknown): answer is Iterating =>
  typeof answer === 'object' &&
  answer !== null &&
  'next' in answer &&
  typeof answer.next === 'function' &&
  (Symbol.asyncIterator in answer || Symbol.iterator in answer)

const isDone = (result: unknown) => (result as { done?: boolean } | undefined)?.done === true

/**
 * Runs every read of a streamed answer inside one step, which ends when there is nothing left, it broke, or it was stopped.
 * Only the methods of this iterator change, because Elysia and the app may keep more on it, such as the mark of `sse()`.
 */
export function trackIterator(iterator: Iterating, open: () => Step | undefined, onEnd = () => {}) {
  let step: Step | undefined
  const end = (error?: unknown) =>
    safely(() => {
      step?.end(error)
      onEnd()
    })
  const read = (method: Method, isLast: (result: unknown) => boolean) =>
    function (this: unknown, ...args: unknown[]) {
      step ??= safely(open)
      if (!step) return method.apply(iterator, args)
      const check = (result: unknown) => {
        if (isLast(result)) end()
      }
      try {
        const result = step.run(() => method.apply(iterator, args))
        if (result instanceof Promise) result.then(check, end)
        else check(result)
        return result
      } catch (error) {
        end(error)
        throw error
      }
    }
  const replace = (name: 'next' | 'return', value: Method) =>
    Reflect.defineProperty(iterator, name, { configurable: true, writable: true, value })
  const { next, return: stop } = iterator
  replace('next', read(next, isDone))
  if (stop)
    replace(
      'return',
      read(stop, () => true),
    )
  return end
}

/** A streamed answer has a step of its own next to the handler, which returned long before the last part */
export class StreamedAnswer {
  /** Elysia reads the first part before it answers, unless a hook of the app made something else of the answer */
  #isRead = false
  readonly #ended = Promise.withResolvers<void>()

  constructor(iterator: Iterating, request: Request) {
    const open = () => {
      const step = startStep({ name: 'stream response', layer: 'handler', native: 'streamed response' })
      this.#isRead = step !== undefined
      return step
    }
    const end = trackIterator(iterator, open, this.#ended.resolve)
    // Elysia stops reading when the caller has left, but notices it only at the next part, which may never come
    request.signal?.addEventListener('abort', () => end(), { once: true })
  }

  /** Calls back when the caller has the last part, or at once when nobody reads the stream */
  whenOver(then: () => void) {
    if (this.#isRead) void this.#ended.promise.then(() => safely(then))
    else then()
  }
}
