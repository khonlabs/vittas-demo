import { createFileRoute } from '@tanstack/react-router'
import { AccountPage } from '~/features/settings/account-page'

export const Route = createFileRoute('/_app/account/')({
  head: () => ({ meta: [{ title: 'Profile | Vitthas' }] }),
  component: AccountPage,
})
