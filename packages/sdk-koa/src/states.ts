import type { Context } from './koa'
import { RequestState } from './request'

/** Under `ctx.request`, which an object that inherits from a context or stands in for it has too */
const states = new WeakMap<object, RequestState>()

export const stateOf = (context: Context) => states.get(context.request)

/** Starts to follow a request */
export function follow(context: Context) {
  const state = new RequestState(context)
  states.set(context.request, state)
  return state
}
