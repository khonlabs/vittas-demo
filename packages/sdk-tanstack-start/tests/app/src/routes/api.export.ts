import { createFileRoute } from '@tanstack/react-router'
import { pause } from '../server/pause'

export const Route = createFileRoute('/api/export')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: () =>
          new Response(
            (async function* () {
              yield 'first,'
              await pause(5)
              yield 'second'
            })() as unknown as BodyInit,
          ),
      }),
  },
})
