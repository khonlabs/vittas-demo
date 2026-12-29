import { safely } from '@vittas/sdk'
import type { App, Handle } from './app'

type Answers = App['router']['response']

/** Bun bundles the page behind this for the browser, which only Bun itself can answer with */
const isPage = (answer: unknown) => String(answer) === '[object HTMLBundle]'

/**
 * Elysia makes the answers of routes such as `.get('/health', 'ok')` once, and gives them to Bun, which then never calls the app.
 * It stops doing so when something is around every request, as ours is, and falls back to code that cannot send a Promise or a page of Bun.
 * So we give Bun a function for each of these routes, which sends the same answer.
 */
export function keepConstantAnswers(
  app: App,
  trace: (handle: Handle) => Handle,
  isOurs: (fn: unknown) => boolean,
) {
  const { serve } = app.config

  /** Elysia does the same when a hook of the app has to see every request */
  const isSeenByApp = () =>
    [app.event.request, app.event.trace].some((hooks) => Array.isArray(hooks) && hooks.length > 0) ||
    app.extender.higherOrderFunctions.some(({ fn }) => !isOurs(fn))

  function handlerOf(answer: unknown) {
    if (isPage(answer)) return answer
    if (answer instanceof Response) return trace(() => answer.clone())
    if (answer instanceof Promise)
      return trace(async (request) => {
        const answered: unknown = await answer
        return answered instanceof Response ? answered.clone() : app.fetch(request)
      })
    return undefined
  }

  function routesOf(answers: Answers) {
    const routes: Record<string, Record<string, unknown>> = {}
    for (const [path, methods] of Object.entries(answers)) {
      // Before Bun 1.2.14 there is one answer for all methods, and Elysia sends those by itself
      if (!methods || methods instanceof Response || methods instanceof Promise) continue
      const handlers = Object.entries(methods).map(([method, answer]) => [method, handlerOf(answer)] as const)
      const known = handlers.filter(([, handler]) => handler)
      if (known.length > 0) routes[encodeURI(path)] = Object.fromEntries(known)
    }
    return routes
  }

  app.config.serve = Object.defineProperty({ ...serve }, 'routes', {
    configurable: true,
    enumerable: true,
    // Elysia asks for them when it starts to listen, and again when plugins that load later are there
    get: () =>
      isSeenByApp() ? serve?.routes : { ...safely(() => routesOf(app.router.response)), ...serve?.routes },
  })
}
