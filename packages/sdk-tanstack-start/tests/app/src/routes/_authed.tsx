import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authed')({
  beforeLoad: ({ search }) => {
    if (!('signedIn' in search)) throw redirect({ to: '/' })
  },
})
