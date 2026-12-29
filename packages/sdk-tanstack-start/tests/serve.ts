/** Serves what Vite built, the way TanStack Start says to do it without Nitro */
import { serve } from 'srvx'
import { staticMiddleware } from 'srvx/static'

// Not written as a text here, or the bundle for Node.js would swallow the app
const { default: entry } = (await import(process.env.ENTRY!)) as {
  default: { fetch: (request: Request) => Response }
}
await serve({
  port: Number(process.env.PORT),
  fetch: entry.fetch,
  silent: true,
  middleware: [staticMiddleware({ dir: process.env.ASSETS! })],
}).ready()
console.log('listening')
