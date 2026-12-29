import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_authed/account')({
  loader: { handler: () => ({ name: 'Mali' }), staleReloadMode: 'background' },
  component: () => <p>{Route.useLoaderData().name}</p>,
})
