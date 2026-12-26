import { createFileRoute } from '@tanstack/react-router'
import { answerDiscovery } from '~/server'

export const Route = createFileRoute('/.well-known/$')({
  server: { handlers: { ANY: ({ request }) => answerDiscovery(request) } },
})
