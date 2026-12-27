import { useStore } from '@tanstack/react-form'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { type EmailProvider, type EmailSettings, EmailSettingsSchema } from '@vittas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { useAppForm } from '~/components/form'
import { PageHeader, Section } from '~/components/page'
import { SendTest } from '~/components/send-test'
import { api } from '~/lib/api'
import { EMAIL_PROVIDERS } from '~/lib/email-providers'
import { queries } from '~/lib/queries'
import { useCurrentUser } from '~/lib/session'
import { CustomFields, emailForm, KeyFields, SmtpFields } from './email-fields'

export function EmailSettingsPage() {
  const { saved } = useSuspenseQuery(queries.emailSettings()).data
  return (
    <>
      <PageHeader
        title="Email"
        note="The service that sends alerts, sign-up codes and password links. Every organization on this installation shares it."
      />
      <div className="space-y-section">
        <EmailForm key={saved?.provider} saved={saved} />
        {saved && <TurnOffEmail />}
      </div>
    </>
  )
}

/** The alert rule form also needs to know whether email works yet. */
function useRefreshEmail() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries(queries.emailSettings()),
      queryClient.invalidateQueries({ queryKey: ['alerts'] }),
    ])
}

/** Going back to the provider in use restores the saved values. Others start empty, with the same sender. */
const valuesFor = (provider: EmailProvider, saved: EmailSettings | null, from: string): EmailSettings =>
  saved?.provider === provider ? saved : { ...EMAIL_PROVIDERS[provider].initial, from }

function EmailForm({ saved }: { saved: EmailSettings | null }) {
  const { email } = useCurrentUser()
  const refresh = useRefreshEmail()
  const save = useMutation({
    mutationFn: api.saveEmailSettings,
    onSuccess: async () => {
      await refresh()
      toast.success('Email settings saved')
    },
  })
  const form = useAppForm({
    ...emailForm,
    defaultValues: saved ?? emailForm.defaultValues,
    onSubmit: ({ value, formApi }) =>
      save.mutateAsync(value).then(
        (withoutSecrets) => formApi.reset(withoutSecrets),
        () => {},
      ),
  })
  const values = useStore(form.store, (state) => state.values)
  const { provider } = values
  const settings = EmailSettingsSchema.safeParse(values).data
  return (
    <form.AppForm>
      <form.FormBody error={save.error} className="max-w-xl space-y-5">
        <form.AppField name="provider">
          {(field) => (
            <field.SelectField
              label="Provider"
              options={EMAIL_PROVIDERS}
              onChange={(next) => {
                save.reset()
                form.reset(valuesFor(next, saved, values.from), { keepDefaultValues: true })
              }}
            />
          )}
        </form.AppField>
        {provider === 'smtp' ? (
          <SmtpFields form={form} saved={saved} />
        ) : provider === 'custom' ? (
          <CustomFields form={form} saved={saved} />
        ) : (
          <KeyFields form={form} provider={provider} saved={saved} />
        )}
        <form.AppField name="from">
          {(field) => (
            <field.TextField
              label="Sender"
              type="email"
              autoComplete="off"
              placeholder="alerts@example.com"
              hint="Most providers only accept a verified address."
            />
          )}
        </form.AppField>
        <div className="flex flex-wrap items-center gap-3">
          <form.SubmitButton className="w-auto px-5">Save</form.SubmitButton>
          <SendTest
            key={JSON.stringify(values)}
            send={settings && (() => api.testEmailSettings(settings))}
            sent={`Sent to ${email}. If it isn't there, check your spam folder.`}
          />
        </div>
      </form.FormBody>
    </form.AppForm>
  )
}

function TurnOffEmail() {
  const refresh = useRefreshEmail()
  const remove = useMutation({
    mutationFn: api.removeEmailSettings,
    onSuccess: async () => {
      await refresh()
      toast.success('Email turned off')
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <Section
      title="Turn off email"
      note="Deletes these settings with the saved password or key. Rules that send email won't reach anyone, and nobody can reset a forgotten password by email, until you set it up again."
    >
      <ConfirmButton
        variant="destructive"
        size="lg"
        disabled={remove.isPending}
        title="Turn off email?"
        description="Email alerts in every organization will stop arriving, and nobody can reset a forgotten password by email, until you set it up again."
        action="Turn off email"
        onConfirm={() => remove.mutate()}
      >
        Turn off email
      </ConfirmButton>
    </Section>
  )
}
