import { sendEmail } from '@vitthas/alerts'
import { EmailSetting, type EmailSettings, EmailSettingsSchema } from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { EmailSecretRequiredError } from '../errors'
import { guards } from '../guards'
import { confirmDelivery } from '../test-message'

function withoutSecrets(settings: EmailSettings): EmailSettings {
  switch (settings.provider) {
    case 'smtp':
      return { ...settings, password: '' }
    case 'custom':
      return { ...settings, headers: settings.headers.map(({ name }) => ({ name, value: '' })) }
    default:
      return { ...settings, apiKey: '' }
  }
}

/** Fills empty secrets with the saved ones, but only when they go to the same service as before */
function withSavedSecrets(input: EmailSettings, saved: EmailSettings | null): EmailSettings {
  switch (input.provider) {
    case 'smtp': {
      const { host, username } = input
      if (!username) return { ...input, password: '' }
      const isSame = saved?.provider === 'smtp' && saved.host === host && saved.username === username
      const password = input.password || (isSame && saved.password)
      if (!password)
        throw new EmailSecretRequiredError(
          'Enter the password too. There is no saved password for this server and username.',
        )
      return { ...input, password }
    }
    case 'custom': {
      const isSame = saved?.provider === 'custom' && new URL(saved.url).origin === new URL(input.url).origin
      const kept = new Map(isSame ? saved.headers.map(({ name, value }) => [name.toLowerCase(), value]) : [])
      const headers = input.headers.map(({ name, value: entered }) => {
        const value = entered || kept.get(name.toLowerCase())
        if (!value)
          throw new EmailSecretRequiredError(
            `Enter the value of the header ${name} too. There is no saved value for this address.`,
          )
        return { name, value }
      })
      return { ...input, headers }
    }
    default: {
      const apiKey = input.apiKey || (saved?.provider === input.provider && saved.apiKey)
      if (!apiKey) throw new EmailSecretRequiredError('Enter an API key for this provider.')
      return { ...input, apiKey }
    }
  }
}

/** How the whole installation sends email. Secrets are never sent back to the page. */
export const emailSettings = (context: Context) => {
  const { settings } = context
  const complete = async (input: EmailSettings) => withSavedSecrets(input, await settings.read(EmailSetting))

  return new Elysia({ name: 'email-settings', prefix: '/settings/email' })
    .use(guards(context))
    .get('/', { operator: true, response: z.object({ saved: EmailSettingsSchema.nullable() }) }, async () => {
      const saved = await settings.read(EmailSetting)
      return { saved: saved && withoutSecrets(saved) }
    })
    .put(
      '/',
      { operator: true, body: EmailSettingsSchema, response: EmailSettingsSchema },
      async ({ body }) => {
        const completed = await complete(body)
        await settings.save(EmailSetting, completed)
        return withoutSecrets(completed)
      },
    )
    .delete('/', { operator: true }, async ({ status }) => {
      await settings.remove(EmailSetting)
      return status(204)
    })
    .post('/test', { operator: true, body: EmailSettingsSchema }, async ({ user, body, status }) => {
      const text = 'If you received this message, Vitthas can now send alerts by email.'
      await confirmDelivery(
        context,
        sendEmail(await complete(body), {
          to: user.email,
          id: crypto.randomUUID(),
          subject: 'Test email from Vitthas',
          text,
          html: `<p>${text}</p>`,
        }),
      )
      return status(204)
    })
}
