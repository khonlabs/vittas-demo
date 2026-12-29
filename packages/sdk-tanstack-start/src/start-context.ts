import type { AsyncLocalStorage } from 'node:async_hooks'
import { replaceMethod, safely, warn, wrapFunction } from '@vittas/sdk'
import { FunctionMiddleware } from './functions'
import { traceMiddleware } from './middleware'
import { currentRequest, type RequestTrace } from './request'
import { traceRoutes } from './routes'
import type { StartContext, StartInstance, StartOptions } from './start'

/** Where Start keeps what belongs to the request that runs. It is on `globalThis`, because an app can be built into several bundles. */
const STORAGE = Symbol.for('tanstack-start:start-storage-context')

/** The router is made for this request and used right after this, so its routes have to be ready by then */
function watchRouter(request: RequestTrace, { handlerType, getRouter }: StartContext) {
  if (handlerType === 'serverFn') return request.expectFunction()
  // Start waits for the same Promise and reports it when the app cannot make a router
  getRouter().then(
    (router) =>
      safely(() => {
        request.router = router
        traceRoutes(router)
      }),
    () => {},
  )
}

const withFunctions = (context: StartContext): StartContext => ({
  ...context,
  startOptions: {
    ...context.startOptions,
    functionMiddleware: FunctionMiddleware.around(context.startOptions.functionMiddleware),
  },
})

/** Start enters its context when the middleware for all requests is done, and right before it looks at the route or the server function */
export function traceStartContext() {
  const storage = (globalThis as { [STORAGE]?: AsyncLocalStorage<StartContext> })[STORAGE]
  if (!storage) return warn('TanStack Start was not found, so only whole requests are measured')
  replaceMethod(storage, 'run', (run) =>
    wrapFunction(run, (call, [context, fn, ...args]) => {
      const request = currentRequest()
      if (!request) return call()
      const traced = safely(() => withFunctions(context as StartContext)) ?? (context as StartContext)
      return call([
        traced,
        () => {
          safely(() => watchRouter(request, traced))
          const answer = (fn as (...args: unknown[]) => unknown)(...args)
          if (answer instanceof Promise) answer.catch((error: unknown) => (request.refusal = error))
          return answer
        },
      ])
    }),
  )
}

const traceOptions = (options: StartOptions) => {
  safely(() => traceMiddleware(options.requestMiddleware, 'request'))
  return options
}

const traced = new WeakSet<StartInstance>()

/** The middleware for all requests is in `src/start.ts`, and Start asks for it with every request */
export function traceStartInstance(instance: StartInstance | undefined) {
  if (!instance || traced.has(instance)) return
  traced.add(instance)
  const { getOptions } = instance
  instance.getOptions = () => {
    const options = getOptions()
    return options instanceof Promise ? options.then(traceOptions) : traceOptions(options)
  }
}
