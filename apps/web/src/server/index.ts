import { createApp } from './app'
import { connectContext } from './context'
import { createMcpEndpoint } from './mcp/endpoint'
import { dropScratches } from './transfer/scratch'

/* Everything here is connected to real databases. Never import it from code that runs in the browser. */

const context = await connectContext()
export const app = createApp(context)

// An import that was cut off by a restart leaves its databases behind
dropScratches(context).catch((error) => context.log.warn('Could not clean up after an import', { error }))

const notFound = async () => new Response(null, { status: 404 })

/** `/mcp`, where AI assistants read data */
export const answerMcp = createMcpEndpoint(context) ?? notFound

/** `/.well-known`, where an assistant finds out how to ask for access. The standard fixes these addresses, so they can't be under /api. */
export const answerDiscovery = context.mcpUrl ? context.auth.handler : notFound
