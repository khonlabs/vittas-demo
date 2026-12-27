import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/server/')({
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/server/email', search, replace: true })
  },
})
