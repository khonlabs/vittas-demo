import { safely, traceFunction } from '@vittas/sdk'
import { FW } from '@vittas/semantics'
import { startHeldStep } from './held-step'
import { traceMiddleware } from './middleware'
import { currentRequest } from './request'
import type { FunctionMeta, Input, Middleware } from './start'
import { traceValidator } from './validator'

/** A server function answers a caller, or it is a part of the work for one, such as when a loader calls it */
function startFunction(meta: FunctionMeta) {
  const request = currentRequest()
  const isCalled = request?.isAnswering(meta) ?? false
  if (request && isCalled) request.isInside = true
  return startHeldStep(
    {
      name: meta.name,
      layer: isCalled ? 'handler' : 'provider',
      native: 'server function',
      attributes: { [FW.module]: meta.filename },
    },
    isCalled,
  )
}

const traced = new WeakSet<Middleware>()

/** Start turns the handler of a server function into the last middleware of its list */
function traceHandler(last: Middleware | undefined) {
  if (!last?.options.server || traced.has(last)) return
  traced.add(last)
  const { options } = last
  if (options.validator) options.validator = traceValidator(options.validator)
  options.server = traceFunction(options.server!, ([input]) => startFunction((input as Input).serverFnMeta!))
}

function traceFunctionList(list: Middleware[]) {
  traceMiddleware(list.slice(0, -1), 'function')
  traceHandler(list.at(-1))
}

/**
 * The middleware that the app has for every server function. Start adds the list of the function that it is about to run to this one,
 * which is the only moment when that list can be seen from outside.
 */
export class FunctionMiddleware extends Array<Middleware> {
  static override get [Symbol.species]() {
    return Array
  }

  static around(list: Middleware[] = []) {
    traceMiddleware(list, 'function')
    const watched = new FunctionMiddleware()
    watched.push(...list)
    return watched
  }

  override concat(...lists: (Middleware | ConcatArray<Middleware>)[]): Middleware[] {
    for (const list of lists) if (Array.isArray(list)) safely(() => traceFunctionList(list as Middleware[]))
    return super.concat(...lists)
  }
}
