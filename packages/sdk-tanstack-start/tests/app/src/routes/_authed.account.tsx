import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_authed/account')({
  loader: { handler: () => ({ name: 'Mali' }), staleReloadMode: 'background' },
  component: Account,
})

function Account() {
  return <p>{Route.useLoaderData().name}</p>
}
