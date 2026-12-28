import { createStartHandler, defaultStreamHandler } from '@tanstack/react-start/server'

/** The entry that TanStack Start has by itself prints every error as text. Here they go on to `http-server.ts`, which logs them. */
export default { fetch: createStartHandler(defaultStreamHandler) }
