import { createFileRoute, redirect } from '@tanstack/react-router'
import { SignUpPage } from '~/features/account/sign-up-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_focus/signup')({
  beforeLoad: async ({ context }) => {
    const { user } = await context.queryClient.ensureQueryData(queries.session())
    if (user) throw redirect({ to: '/' })
  },
  head: () => ({ meta: [{ title: 'Create your account | Vittas' }] }),
  component: SignUpPage,
})
