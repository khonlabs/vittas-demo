import { createFileRoute, redirect } from '@tanstack/react-router'
import { ForgotPasswordPage } from '~/features/account/forgot-password-page'
import { queries } from '~/lib/queries'

export const Route = createFileRoute('/_focus/forgot-password')({
  beforeLoad: async ({ context }) => {
    const { emailsPasswordResets } = await context.queryClient.ensureQueryData(queries.session())
    // The sign-in page says what to do instead
    if (!emailsPasswordResets) throw redirect({ to: '/login' })
  },
  head: () => ({ meta: [{ title: 'Forgot your password? | Vittas' }] }),
  component: ForgotPasswordPage,
})
