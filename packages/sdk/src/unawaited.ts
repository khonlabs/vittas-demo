import { clearImmediate, setImmediate } from 'node:timers'
import { now } from './clock'
import { contexts } from './contexts'
import { type Members, replaceMembers } from './members'
import type { EndStep } from './promises'
import type { Timed } from './step'
import { enclosing } from './step-context'

/** Calls `forget` once whoever called what runs now cannot be about to use its work anymore. Returns how to cancel that. */
function whenForgotten(forget: () => void) {
  const around = enclosing(contexts.active())
  if (around && !around.isOver) return around.whenOver(forget)
  // Nothing around it ends later, so who called it has until the end of this turn
  const turn = setImmediate(forget)
  return () => clearImmediate(turn)
}

/** Work that calls have returned and that nobody has used yet */
class Unused {
  readonly #calls = new Set<{ end: EndStep; keep: () => void }>()
  readonly #release: () => void

  /** `release` runs once, before the work is used or when every call is forgotten */
  constructor(release: () => void) {
    this.#release = release
  }

  add(step: Timed, end: EndStep) {
    const returnedAt = now()
    const keep = whenForgotten(() => {
      this.#calls.delete(call)
      if (this.#calls.size === 0) this.#release()
      step.end(undefined, returnedAt)
    })
    const call = { end, keep }
    this.#calls.add(call)
  }

  /** Returns the end of every call that has returned this work */
  use(): EndStep {
    this.#release()
    for (const { keep } of this.#calls) keep()
    return (error, value) => {
      for (const { end } of this.#calls) end(error, value)
    }
  }
}

const unused = new WeakMap<object, Unused>()

/**
 * Ends the step of work that others may know too, such as a Promise that the app keeps, or that starts only when someone uses it, such as a query.
 * The work itself has to stay the same object, and listening to it would start it or change what happens when it fails.
 * So this puts members in the place of those that people use it with, only for the first use. They call `begin`, which returns the end of the step.
 */
export function endWhenUsed(
  step: Timed,
  work: object,
  end: EndStep,
  membersOf: (begin: () => EndStep) => Members,
) {
  // The app can return the same work again and again before anyone uses it
  const known = unused.get(work)
  if (known) return known.add(step, end)
  const restore = replaceMembers(
    work,
    membersOf(() => state.use()),
  )
  if (!restore) return end(undefined)
  const state = new Unused(() => {
    unused.delete(work)
    restore()
  })
  unused.set(work, state)
  state.add(step, end)
}
