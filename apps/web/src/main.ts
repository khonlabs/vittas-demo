import { join } from 'node:path'
import { createLogger, onShutdown, parseEnv, readEnv } from '@vittas/runtime'
import { z } from 'zod'
import { startHttpServer } from './http-server'

/* Production entry point. During development Vite runs the server instead. */

const log = createLogger('web')
const { PORT } = parseEnv(z.object({ PORT: z.coerce.number().int().default(3000) }))
const { PUBLIC_URL } = readEnv()

/** Output of `vite build`, next to this file after the build */
const { default: app } = await import(join(import.meta.dir, 'server/server-entry.js'))

const server = startHttpServer({
  port: PORT,
  files: join(import.meta.dir, 'client'),
  // Vittas has no certificate of its own, so with HTTPS there is always something in front that has one
  isBehindProxy: PUBLIC_URL?.startsWith('https://') ?? false,
  fetch: app.fetch,
  log,
})
await server.ready()
log.info('Ready', { port: PORT })

onShutdown(log, () => server.close())
