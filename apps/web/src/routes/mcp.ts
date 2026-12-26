import { createFileRoute } from '@tanstack/react-router'
import { answerMcp } from '~/server'

export const Route = createFileRoute('/mcp')({
  server: { handlers: { ANY: ({ request }) => answerMcp(request) } },
})
