import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { SIGN_UP_CODE_LENGTH, type SignUpInput, SignUpInputSchema } from '@vittas/contracts'
import { toast } from 'sonner'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { FocusPage, PageHeader, TextLink } from '~/components/page'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { LockIcon } from '~/icons'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useSignedIn } from './use-signed-in'

export function SignUpPage() {
  const { canSignUp } = useSuspenseQuery(queries.session()).data
  return canSignUp ? <NewAccount /> : <InviteOnly />
}

const InviteOnly = () => (
  <EmptyState
    picture={LockIcon}
    title={<h1>New accounts need an invite link</h1>}
    action={<TextLink to="/login">Go to sign in</TextLink>}
  >
    Ask someone who already uses Vittas here for one. It opens the page where you create your account and join
    their team.
  </EmptyState>
)

/** Where Vittas can send email, the account is only created once the address is confirmed with a code. */
function NewAccount() {
  const onSignedIn = useSignedIn()
  const goOn = () => onSignedIn('/organizations/new')
  const signUp = useMutation({
    mutationFn: api.signUp,
    meta: { refresh: false },
    onSuccess: async (code) => {
      if (!code) await goOn()
    },
  })
  // Lives up here, so everything is still filled in when someone comes back from the code to correct the address
  const form = useAppForm({
    defaultValues: { name: '', email: '', password: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: SignUpInputSchema.omit({ code: true }) },
    onSubmit: ({ value }) => signUp.mutateAsync(value).catch(() => {}),
  })
  if (signUp.data) return <ConfirmEmail account={signUp.variables} onDone={goOn} onBack={signUp.reset} />
  return (
    <FocusPage>
      <SignUpHeader />
      <form.AppForm>
        <form.FormBody error={signUp.error} className="space-y-5">
          <form.AppField name="name">
            {(field) => <field.TextField label="Name" autoComplete="name" autoFocus />}
          </form.AppField>
          <form.AppField name="email">
            {(field) => <field.TextField label="Email" type="email" autoComplete="email" />}
          </form.AppField>
          <form.AppField name="password">
            {(field) => (
              <field.TextField
                label="Password"
                type="password"
                autoComplete="new-password"
                hint="At least 10 characters"
              />
            )}
          </form.AppField>
          <form.SubmitButton>Create account</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
      <SignUpFooter />
    </FocusPage>
  )
}

const SignUpHeader = () =>
  useSuspenseQuery(queries.session()).data.needsSetup ? (
    <PageHeader
      title="Welcome to Vittas"
      note="You are the first one here, so this account also manages the settings of this installation."
    />
  ) : (
    <PageHeader title="Create your account" />
  )

const SignUpFooter = () => (
  <p className="mt-8 text-muted-foreground">
    {useSuspenseQuery(queries.session()).data.needsSetup ? (
      <>
        Used Vittas before? <TextLink to="/import">Import an export</TextLink>
      </>
    ) : (
      <>
        Already have an account? <TextLink to="/login">Sign in</TextLink>
      </>
    )}
  </p>
)

type ConfirmEmailProps = { account: SignUpInput; onDone: () => Promise<void>; onBack: () => void }

function ConfirmEmail({ account, onDone, onBack }: ConfirmEmailProps) {
  const confirm = useMutation({
    mutationFn: ({ code }: { code: string }) => api.signUp({ ...account, code }),
    meta: { refresh: false },
    onSuccess: onDone,
  })
  const sendAgain = useMutation({
    mutationFn: () => api.signUp(account),
    onSuccess: (code) =>
      code?.sent
        ? toast.success('Sent a new code')
        : toast.info('The last code is less than a minute old. Look for it first.'),
    onError: (error) => toast.error(error.message),
  })
  const form = useAppForm({
    defaultValues: { code: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: SignUpInputSchema.pick({ code: true }).required() },
    onSubmit: ({ value }) => confirm.mutateAsync(value).catch(() => {}),
  })
  return (
    <FocusPage>
      <PageHeader
        title="Check your email"
        note={`We sent a code with ${SIGN_UP_CODE_LENGTH} digits to ${account.email}. It works for 10 minutes.`}
      />
      <form.AppForm>
        <form.FormBody error={confirm.error} className="space-y-5">
          <form.AppField name="code">
            {(field) => (
              <field.TextField
                label="Code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={SIGN_UP_CODE_LENGTH}
                autoFocus
              />
            )}
          </form.AppField>
          <form.SubmitButton>Create account</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
      <div className="mt-8 space-y-3 text-muted-foreground">
        <p>Nothing there? Check your spam folder first.</p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            focusableWhenDisabled
            disabled={sendAgain.isPending}
            onClick={() => sendAgain.mutate()}
          >
            Send a new code
          </Button>
          <Button variant="outline" onClick={onBack}>
            Use another email
          </Button>
        </div>
      </div>
    </FocusPage>
  )
}
