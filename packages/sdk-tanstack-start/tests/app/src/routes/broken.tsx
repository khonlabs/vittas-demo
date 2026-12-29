import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/broken')({
  component: () => {
    throw new Error('The page cannot be drawn')
  },
})
