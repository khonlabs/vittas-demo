import { type AnyFunction, wrapFunction, wrapMethod } from '@vittas/sdk'

type Server = { upgrade: AnyFunction }

const upgraded = new WeakSet<Request>()

/** Whether the connection of this request is a WebSocket now. What the app then answers is empty, and nobody gets it. */
export const isUpgraded = (request: Request) => upgraded.has(request)

/** The app gets the server of Bun as its `env`, or puts it in there, and asks it for a WebSocket */
function serverOf(env: unknown): Server | undefined {
  const { server = env } = (env ?? {}) as { server?: unknown }
  return typeof (server as Server | undefined)?.upgrade === 'function' ? (server as Server) : undefined
}

/** Notes which requests become a WebSocket, on `Bun.serve()` */
export function traceUpgrades(env: unknown) {
  const server = process.versions.bun ? serverOf(env) : undefined
  if (!server) return
  wrapMethod(server, 'upgrade', (original) =>
    wrapFunction(original, (call, [request]) => {
      const hasWorked: unknown = call()
      if (hasWorked) upgraded.add(request)
      return hasWorked
    }),
  )
}
