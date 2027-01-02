import { failureOf, safely, type Step } from '@vittas/sdk'

type Method = (...args: unknown[]) => unknown
export type Iterating = { next: Method; return?: Method }

/** What Elysia sends part by part */
export const isIterating = (answer: unknown): answer is Iterating =>
  typeof answer === 'object' &&
  answer !== null &&
  'next' in answer &&
  typeof answer.next === 'function' &&
  (Symbol.asyncIterator in answer || Symbol.iterator in answer)

const isDone = (result: unknown) => (result as { done?: boolean } | undefined)?.done === true

type Watch = {
  /** Called when someone reads the first part */
  open: () => Step | undefined
  /** Called once there is nothing left, it broke, or it was stopped */
  close: (step: Step, error?: unknown) => void
}

/**
 * Runs every read of a streamed answer inside one step.
 * Only the methods of this iterator change, because Elysia and the app may keep more on it, such as the mark of `sse()`.
 */
export class WatchedStream {
  readonly #watch: Watch
  #step: Step | undefined
  #isOver = false

  constructor(iterator: Iterating, watch: Watch) {
    this.#watch = watch
    const { next, return: stop } = iterator
    const replace = (name: 'next' | 'return', value: Method) =>
      Reflect.defineProperty(iterator, name, { configurable: true, writable: true, value })
    replace('next', this.#read(iterator, next, isDone))
    if (stop)
      replace(
        'return',
        this.#read(iterator, stop, () => true),
      )
  }

  #read(iterator: Iterating, method: Method, isLast: (result: unknown) => boolean): Method {
    return (...args) => {
      const step = this.#isOver ? undefined : (this.#step ??= safely(this.#watch.open))
      if (!step) return method.apply(iterator, args)
      const check = (result: unknown) => {
        if (isLast(result)) this.end()
      }
      const fail = (error: unknown) => this.end(failureOf(error))
      try {
        const result = step.run(() => method.apply(iterator, args))
        if (result instanceof Promise) result.then(check, fail)
        else check(result)
        return result
      } catch (error) {
        fail(error)
        throw error
      }
    }
  }

  end(error?: unknown) {
    if (this.#isOver) return
    this.#isOver = true
    const step = this.#step
    if (step) safely(() => this.#watch.close(step, error))
  }
}

/** Elysia reads a stream that the app made itself part by part too, and asks it for an iterator first */
export function whenRead(stream: ReadableStream, hear: (iterator: Iterating) => void) {
  const iterate = stream[Symbol.asyncIterator]
  Object.defineProperty(stream, Symbol.asyncIterator, {
    configurable: true,
    writable: true,
    value() {
      const iterator = iterate.call(stream)
      safely(() => hear(iterator as unknown as Iterating))
      return iterator
    },
  })
}
