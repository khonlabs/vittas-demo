import { now } from './clock'
import { contexts } from './contexts'
import { replaceMembers } from './members'
import type { Timed } from './step'
import { enclosing } from './step-context'
import { endWhenUsed } from './unawaited'

/** Called once with what the work failed with, or with what it returned */
export type EndStep = (error: unknown, value?: unknown) => void

/** `reject()` and `throw undefined` are failures too, but `undefined` means that there was none */
export const failureOf = (error: unknown) => error ?? 'It failed without giving an error'

type Chain = <T, R>(
  result: Promise<T>,
  onValue: (value: T) => R | Promise<R>,
  onError: (error: unknown) => void,
) => Promise<R>

/**
 * Does something when a Promise settles. `onError` only looks at the error, which goes on to the caller.
 * An error lists the functions that waited for it, and people read that in the log of their app.
 * On Bun the list stops at the first `.then`, and on Node.js every `await` of ours would add a line to it.
 */
export const chain: Chain = process.versions.bun
  ? async (result, onValue, onError) => {
      try {
        return onValue(await result)
      } catch (error) {
        onError(failureOf(error))
        throw error
      }
    }
  : (result, onValue, onError) =>
      result.then(onValue, (error: unknown) => {
        onError(failureOf(error))
        throw error
      })

type Watched = { ends: Set<EndStep>; outcome?: Parameters<EndStep> }

/** A class that extends this puts its private fields on the given object, not on a new one */
const Existing = function (object: object) {
  return object
} as unknown as new (object: object) => object

/**
 * What the SDK knows about a Promise, in a private field that the app cannot see.
 * A WeakMap could hold it too, but adding to one takes longer than everything else that is done for a call.
 */
class Known extends Existing {
  #fact: 'new' | Watched | undefined

  static get(promise: object) {
    return #fact in promise ? promise.#fact : undefined
  }

  static set(promise: object, fact: 'new' | Watched) {
    const known = #fact in promise ? promise : new Known(promise)
    known.#fact = fact
  }
}

/** Says that an `async` function has just made this Promise, so nobody else has seen it. One that the SDK has seen before is not new. */
export function markNew(promise: object) {
  if (!Known.get(promise)) Known.set(promise, 'new')
}

/** Listens to a Promise. Returns the one that follows it, for the app to listen to, and what will be known about both. */
function follow(result: Promise<unknown>, end: EndStep) {
  const state: Watched = { ends: new Set([end]) }
  const settle: EndStep = (error, value) => {
    state.outcome = [error, value]
    for (const end of state.ends) end(error, value)
    state.ends.clear()
  }
  const following = chain(
    result,
    (value) => {
      settle(undefined, value)
      return value
    },
    settle,
  )
  return { following, state }
}

/** The caller gets another Promise in place of a new one. The SDK knows when that one settles without listening to it. */
function replaceNew(result: Promise<unknown>, end: EndStep) {
  const { following, state } = follow(result, end)
  Known.set(following, state)
  return following
}

type Then = (
  onValue?: ((value: unknown) => unknown) | null,
  onError?: ((error: unknown) => unknown) | null,
) => unknown
type Thenable = { then: Then }

/** Every value that the app returns comes by here, and a strict Proxy throws when it is asked for something it does not know */
function isThenable(value: unknown): value is Thenable {
  if (typeof value !== 'object' || value === null) return false
  try {
    return typeof (value as Partial<Thenable>).then === 'function'
  } catch {
    return false
  }
}

/** `await` only looks at the `then` of a Promise when its class is another one */
class Observed extends Promise<unknown> {
  /** Some libraries recognize a Promise by the name of its class */
  static override readonly name = 'Promise'

  static override get [Symbol.species]() {
    return Promise
  }
}

/** The members of a Promise that send everyone who listens to it, also with `await`, elsewhere */
const listenedWith = (listen: (listeners: Parameters<Then>) => unknown) => ({
  constructor: Observed,
  // eslint-disable-next-line unicorn/no-thenable -- it is one already, and only this copy of its method is replaced
  then: (...listeners: Parameters<Then>) => listen(listeners),
})

/**
 * Listens to a Promise that the app may listen to more than once.
 * On Node.js an error only lists its callers when each Promise has a single listener, so the app listens to the one that follows.
 * Everyone does until it settles, because listeners run in the order in which they were added.
 */
function share(work: Promise<unknown>, end: EndStep) {
  const { following, state } = follow(work, end)
  const restore = replaceMembers(
    work,
    listenedWith((listeners) => following.then(...listeners)),
  )
  if (restore) state.ends.add(restore)
  Known.set(work, state)
  return following
}

/**
 * Ends the step of work that others may know too, without touching it before the app waits for it.
 *
 * - The function may keep the Promise, as in `return (this.loading ??= this.load())`, and compare it later. So the caller gets the same one
 * - It may have handled its failure already, as in `sending.catch(log); return sending`. Listening to it would hide a failure that nobody handles, or report one that somebody did
 * - A query of Prisma, Knex or postgres.js starts only when someone waits for it, and a part of a larger query never should
 */
function endWhenAwaited(step: Timed, work: Thenable, end: EndStep) {
  const { then } = work
  if (then === (Promise.prototype.then as unknown) && work.constructor === Promise)
    return endWhenUsed(step, work, end, (begin) =>
      listenedWith((listeners) => share(work as Promise<unknown>, begin()).then(...listeners)),
    )
  endWhenUsed(step, work, end, (begin) => ({
    // eslint-disable-next-line unicorn/no-thenable -- the same
    then: (...[onValue, onError]: Parameters<Then>) => {
      const end = begin()
      // The query runs inside the step, and what the app does with its answer does not
      const around = contexts.active()
      return step.run(() =>
        then.call(
          work,
          (value) => {
            end(undefined, value)
            return onValue ? contexts.call(around, onValue, undefined, [value]) : value
          },
          (error) => {
            end(failureOf(error))
            if (onError) return contexts.call(around, onError, undefined, [error])
            throw error
          },
        ),
      )
    },
  }))
}

/**
 * Ends the step of one more call that returned a Promise that somebody waits for already. Nobody can tell whether this caller does too.
 * One that settles only when the app stops would remember every call, so the step ends with the one around it at the latest.
 */
function endWithOthers(step: Timed, { ends }: Watched, end: EndStep) {
  const around = enclosing(contexts.active())
  // Without one, nothing says when the caller is over. That is a middleware, and what it returns settles with the request.
  if (!around || around.isOver) return void ends.add(end)
  const returnedAt = now()
  const endKept: EndStep = (error, value) => {
    keep()
    end(error, value)
  }
  const keep = around.whenOver(() => {
    ends.delete(endKept)
    step.end(undefined, returnedAt)
  })
  ends.add(endKept)
}

/** Ends the step when the Promise settles. Any other value means the work is already done. */
export function endWhenSettled<T>(step: Timed, result: T, end: EndStep = (error) => step.end(error)): T {
  if (!isThenable(result)) {
    end(undefined, result)
    return result
  }
  const known = Known.get(result)
  if (known === 'new') return replaceNew(result as unknown as Promise<unknown>, end) as T
  if (known?.outcome) end(...known.outcome)
  else if (known) endWithOthers(step, known, end)
  else endWhenAwaited(step, result, end)
  return result
}
