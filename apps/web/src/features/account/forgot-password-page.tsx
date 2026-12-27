import { useMutation } from '@tanstack/react-query'
import { ForgotPasswordInputSchema } from '@vittas/contracts'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { BackLink, FocusPage, PageHeader } from '~/components/page'
import { api } from '~/lib/api'

export function ForgotPasswordPage() {
  const send = useMutation({ mutationFn: api.forgotPassword })
  const form = useAppForm({
    defaultValues: { email: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: ForgotPasswordInputSchema },
    onSubmit: ({ value }) => send.mutateAsync(value).catch(() => {}),
  })
  const back = <BackLink to="/login">Back to sign in</BackLink>
  // Doesn't say whether there is an account, because anyone can ask
  if (send.isSuccess)
    return (
      <FocusPage>
        <PageHeader
          back={back}
          title="Check your email"
          note={`If ${send.variables.email} has an account, a link to set a new password is on its way. It works once, within 24 hours.`}
        />
      </FocusPage>
    )
  return (
    <FocusPage>
      <PageHeader back={back} title="Forgot your password?" note="We send you a link to set a new one." />
      <form.AppForm>
        <form.FormBody error={send.error} className="space-y-5">
          <form.AppField name="email">
            {(field) => <field.TextField label="Email" type="email" autoComplete="email" autoFocus />}
          </form.AppField>
          <form.SubmitButton>Send the link</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
    </FocusPage>
  )
}
