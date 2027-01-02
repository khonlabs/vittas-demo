import { createFileRoute } from '@tanstack/react-router'
import { answerWeb } from '@vittas/testing/open-answers-app'

export const Route = createFileRoute('/api/answers/$name')({
  server: {
    handlers: {
      GET: ({ params }) => answerWeb(params.name),
      POST: ({ params }) => answerWeb(params.name),
    },
  },
})
