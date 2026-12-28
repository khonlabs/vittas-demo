import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChangePasswordInputSchema, ProfileInputSchema } from '@vittas/contracts'
import { toast } from 'sonner'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { PageHeader, Section } from '~/components/page'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useCurrentUser } from '~/lib/session'
import { AlertEmails } from './alert-emails'

export function AccountPage() {
  return (
    <>
      <PageHeader
        title="Profile"
        note="Your name as your team sees it, the email you sign in with, and your password."
      />
      <div className="space-y-section">
        <Profile />
        <AlertEmails />
        <ChangePassword />
      </div>
    </>
  )
}

function Profile() {
  const { name, email } = useCurrentUser()
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: api.updateProfile,
    onSuccess: async () => {
      form.resetField('currentPassword')
      await Promise.all([
        queryClient.invalidateQueries(queries.session()),
        // The name also shows in the member list of every organization the user is in
        queryClient.invalidateQueries({ queryKey: ['members'] }),
      ])
      toast.success('Saved')
    },
  })
  const form = useAppForm({
    defaultValues: { name, email, currentPassword: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: ProfileInputSchema.required() },
    onSubmit: ({ value }) => save.mutateAsync(value).catch(() => {}),
  })
  return (
    <Section title="Name and email">
      <form.AppForm>
        <form.FormBody error={save.error} className="max-w-xl space-y-5">
          <form.AppField name="name">
            {(field) => <field.TextField label="Name" autoComplete="name" />}
          </form.AppField>
          <form.AppField name="email">
            {(field) => <field.TextField label="Email" type="email" autoComplete="email" />}
          </form.AppField>
          <form.Subscribe selector={({ values }) => values.email !== email}>
            {(isNewEmail) =>
              isNewEmail && (
                <form.AppField name="currentPassword">
                  {(field) => (
                    <field.TextField
                      label="Current password"
                      type="password"
                      autoComplete="current-password"
                      hint="You sign in with this email, so changing it needs your password"
                    />
                  )}
                </form.AppField>
              )
            }
          </form.Subscribe>
          <form.SubmitButton className="w-auto px-5">Save</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
    </Section>
  )
}

function ChangePassword() {
  const { email } = useCurrentUser()
  const change = useMutation({
    mutationFn: api.changePassword,
    onSuccess: () => {
      form.reset()
      toast.success('Password changed. Other devices have to sign in again.')
    },
  })
  const form = useAppForm({
    defaultValues: { currentPassword: '', newPassword: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: ChangePasswordInputSchema },
    onSubmit: ({ value }) => change.mutateAsync(value).catch(() => {}),
  })
  return (
    <Section title="Change password">
      <form.AppForm>
        <form.FormBody error={change.error} className="max-w-xl space-y-5">
          {/* Password managers need to know which account the new password belongs to */}
          <input hidden type="email" autoComplete="username" value={email} readOnly />
          <form.AppField name="currentPassword">
            {(field) => (
              <field.TextField label="Current password" type="password" autoComplete="current-password" />
            )}
          </form.AppField>
          <form.AppField name="newPassword">
            {(field) => (
              <field.TextField
                label="New password"
                type="password"
                autoComplete="new-password"
                hint="At least 10 characters"
              />
            )}
          </form.AppField>
          <form.SubmitButton className="w-auto px-5">Change password</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
    </Section>
  )
}
