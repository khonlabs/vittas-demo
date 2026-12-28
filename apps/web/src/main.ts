import { join } from 'node:path'
import { createLogger, onShutdown, parseEnv } from '@vittas/runtime'
import { z } from 'zod'
import { startHttpServer } from './http-server'

/* Production entry point. During development Vite runs the server instead. */

const log = createLogger('web')
const { PORT } = parseEnv(z.object({ PORT: z.coerce.number().int().default(3000) }))

/** Output of `vite build`, next to this file after the build */
const { default: app } = await import(join(import.meta.dir, 'server/server-entry.js'))

const server = startHttpServer({ port: PORT, files: join(import.meta.dir, 'client'), fetch: app.fetch, log })
await server.ready()
log.info('Ready', { port: PORT })

onShutdown(log, () => server.close())
