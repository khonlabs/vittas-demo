import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { useSearch } from '@tanstack/react-router'
import { SignInInputSchema } from '@vittas/contracts'
import { CodeBlock } from '~/components/code-block'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { FocusPage, PageHeader, TextLink } from '~/components/page'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useSignedIn } from './use-signed-in'

const RESET_COMMAND = 'docker compose exec web bun apps/web/dist/reset-password.js you@example.com'

export function LoginPage() {
  const { next = '/' } = useSearch({ from: '/_focus/login' })
  const { canSignUp, emailsPasswordResets } = useSuspenseQuery(queries.session()).data
  const onSignedIn = useSignedIn()
  const signIn = useMutation({
    mutationFn: api.signIn,
    meta: { refresh: false },
    onSuccess: () => onSignedIn(next),
  })
  const form = useAppForm({
    defaultValues: { email: '', password: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: SignInInputSchema },
    onSubmit: ({ value }) => signIn.mutateAsync(value).catch(() => {}),
  })
  return (
    <FocusPage below={!emailsPasswordResets && <AskForPassword />}>
      <PageHeader title="Sign in" />
      <form.AppForm>
        <form.FormBody error={signIn.error} className="space-y-5">
          <form.AppField name="email">
            {(field) => <field.TextField label="Email" type="email" autoComplete="email" autoFocus />}
          </form.AppField>
          <form.AppField name="password">
            {(field) => <field.TextField label="Password" type="password" autoComplete="current-password" />}
          </form.AppField>
          <form.SubmitButton>Sign in</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
      <div className="mt-8 space-y-3 text-muted-foreground">
        {canSignUp && (
          <p>
            New to Vittas? <TextLink to="/signup">Create an account</TextLink>
          </p>
        )}
        {emailsPasswordResets && <TextLink to="/forgot-password">Forgot your password?</TextLink>}
      </div>
    </FocusPage>
  )
}

/** Works without email. Whoever can reach the server is the real operator. */
const AskForPassword = () => (
  <details className="mt-3 text-sm text-muted-foreground">
    <summary className="cursor-pointer font-medium underline decoration-muted-foreground/60 underline-offset-4 hover:decoration-current outline-none focus-visible:ring-2 focus-visible:ring-ring">
      Forgot your password?
    </summary>
    <div className="mt-3 space-y-3">
      <p>Ask the person who installed Vittas for a link to set a new password.</p>
      <p>
        If that is you, run this command in the folder where Vittas is installed. Then open the link it
        prints, or send it on.
      </p>
      <CodeBlock title="Terminal" code={RESET_COMMAND} />
    </div>
  </details>
)
