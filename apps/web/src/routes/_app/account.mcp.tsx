import { createFileRoute } from '@tanstack/react-router'
import { McpPage } from '~/features/assistants/mcp-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_app/account/mcp')({
  loader: ({ context }) => context.queryClient.ensureQueryData(queries.assistants()),
  head: () => ({ meta: [{ title: 'MCP | Vittas' }] }),
  component: McpPage,
})
