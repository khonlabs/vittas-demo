import { formOptions, useStore } from '@tanstack/react-form'
import { EMAIL_FIELDS, type EmailSettings, EmailSettingsSchema } from '@vitthas/contracts'
import { Plus, X } from 'lucide-react'
import { validateOnSubmit, withForm } from '~/components/form'
import { KeyPageLink } from '~/components/key-page-link'
import { Button } from '~/components/ui/button'
import { EMAIL_PROVIDERS, type KeyProvider } from '~/lib/email-providers'

export const emailForm = formOptions({
  defaultValues: EMAIL_PROVIDERS.resend.initial as EmailSettings,
  validationLogic: validateOnSubmit,
  validators: { onDynamic: EmailSettingsSchema },
})

const KEEP_KEY = 'Leave empty to keep the current key'

/** For the services that only need their key. `saved` is what is in use now, without its secrets. */
export const KeyFields = withForm({
  ...emailForm,
  props: { provider: 'resend' as KeyProvider, saved: null as EmailSettings | null },
  render: function KeyFields({ form, provider, saved }) {
    const { label, keyLabel, keyPage } = EMAIL_PROVIDERS[provider]
    return (
      <>
        <form.AppField name="apiKey">
          {(field) => (
            <field.TextField
              type="password"
              label={keyLabel}
              autoComplete="off"
              placeholder={saved?.provider === provider ? KEEP_KEY : undefined}
              hint={<KeyPageLink href={keyPage}>{`Create a key for ${label}`}</KeyPageLink>}
            />
          )}
        </form.AppField>
        {provider === 'mailgun' && (
          <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <form.AppField name="domain">
              {(field) => (
                <field.TextField
                  label="Sending domain"
                  placeholder="mg.example.com"
                  autoComplete="off"
                  spellCheck={false}
                  hint="A domain you have verified in Mailgun."
                />
              )}
            </form.AppField>
            <form.AppField name="region">
              {(field) => (
                <field.SelectField label="Region" options={{ us: { label: 'US' }, eu: { label: 'EU' } }} />
              )}
            </form.AppField>
          </div>
        )}
      </>
    )
  },
})

export const SmtpFields = withForm({
  ...emailForm,
  props: { saved: null as EmailSettings | null },
  render: function SmtpFields({ form, saved }) {
    return (
      <>
        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <form.AppField name="host">
            {(field) => (
              <field.TextField
                label="Server"
                placeholder="smtp.example.com"
                autoComplete="off"
                spellCheck={false}
                hint="Works with every provider that has SMTP, such as Gmail or Amazon SES."
              />
            )}
          </form.AppField>
          <form.AppField name="port">
            {(field) => <field.NumberField label="Port" inputMode="numeric" min={1} max={65535} />}
          </form.AppField>
        </div>
        <form.AppField name="username">
          {(field) => (
            <field.TextField
              label="Username"
              autoComplete="off"
              spellCheck={false}
              hint="Leave empty if the server doesn't need a sign-in."
            />
          )}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <field.TextField
              label="Password"
              type="password"
              autoComplete="new-password"
              hint={
                saved?.provider === 'smtp' && saved.username
                  ? 'Leave empty to keep the saved password.'
                  : 'Gmail needs an app password, not your account password.'
              }
            />
          )}
        </form.AppField>
      </>
    )
  },
})

const FIELDS = EMAIL_FIELDS.map((name) => `{{${name}}}`).join(' ')

export const CustomFields = withForm({
  ...emailForm,
  props: { saved: null as EmailSettings | null },
  render: function CustomFields({ form, saved }) {
    const savedHeaders = saved?.provider === 'custom' ? saved.headers : []
    const isSaved = (name: string) =>
      savedHeaders.some((header) => header.name.toLowerCase() === name.trim().toLowerCase())
    const names = useStore(form.store, ({ values }) =>
      values.provider === 'custom' ? values.headers.map(({ name }) => name) : [],
    )
    return (
      <>
        <form.AppField name="url">
          {(field) => (
            <field.TextField
              label="API endpoint"
              type="url"
              placeholder="https://api.example.com/v1/send"
              autoComplete="off"
              spellCheck={false}
              hint="Vitthas sends one POST request here for each email."
            />
          )}
        </form.AppField>
        <form.AppField name="headers" mode="array">
          {(headers) => (
            <div className="space-y-3">
              {names.map((name, index) => (
                // Rows have no ID of their own, and their values come from the form
                <div key={index} className="flex items-start gap-3">
                  <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
                    <form.AppField name={`headers[${index}].name`}>
                      {(field) => (
                        <field.TextField
                          label="Header"
                          placeholder="Authorization"
                          autoComplete="off"
                          autoCapitalize="off"
                          spellCheck={false}
                        />
                      )}
                    </form.AppField>
                    <form.AppField name={`headers[${index}].value`}>
                      {(field) => (
                        <field.TextField
                          label="Value"
                          type="password"
                          autoComplete="off"
                          placeholder={
                            isSaved(name) ? 'Leave empty to keep the current value' : 'Bearer your-api-key'
                          }
                        />
                      )}
                    </form.AppField>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    className="mt-6"
                    aria-label={`Remove header ${name}`}
                    onClick={() => headers.removeValue(index)}
                  >
                    <X aria-hidden />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => headers.pushValue({ name: '', value: '' })}
              >
                <Plus aria-hidden /> Add a header
              </Button>
              <p className="text-xs text-muted-foreground">
                The API key goes in a header, written the way your service asks for it.
              </p>
            </div>
          )}
        </form.AppField>
        <form.AppField name="body">
          {(field) => (
            <field.TextAreaField
              label="Body"
              rows={8}
              autoCapitalize="off"
              spellCheck={false}
              hint={`Change this only if your service uses other field names. Vitthas fills in ${FIELDS}`}
            />
          )}
        </form.AppField>
      </>
    )
  },
})
