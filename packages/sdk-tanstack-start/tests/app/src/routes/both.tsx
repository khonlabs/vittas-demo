import { createFileRoute } from '@tanstack/react-router'

/** One address for a page and an API. The handler can answer, or let the page do it. */
export const Route = createFileRoute('/both')({
  server: {
    handlers: {
      GET: ({ next, request }) =>
        request.headers.get('accept') === 'application/json' ? Response.json({ data: true }) : next(),
    },
  },
  component: () => <p>The page</p>,
})
