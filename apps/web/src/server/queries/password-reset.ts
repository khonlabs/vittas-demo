import { composePasswordResetEmail, sendEmail } from '@vittas/alerts'
import { EmailSetting, type PasswordReset, type PasswordResetLink } from '@vittas/contracts'
import { createToken, type Database, schema } from '@vittas/postgres'
import { eq } from 'drizzle-orm'
import type { Auth } from '../auth'
import type { Context } from '../context'
import { LinkExpiredError, NotFoundError } from '../errors'
import { createLimit } from '../limit'

const { verification } = schema

const RESET_AGE_MS = 24 * 60 * 60_000
/** Anyone can ask for someone else's account, so nobody gets more than one email a minute */
const waitForEmail = createLimit(1, 60_000)

type Stores = { postgres: Database; auth: Auth }

/** The format Better Auth's `resetPassword` uses to find a token. */
const identifierOf = (token: string) => `reset-password:${token}`

/** Whoever has an old link must not get in once the password or the email has changed. */
export const endPasswordResets = (db: Pick<Database, 'delete'>, userId: string) =>
  db.delete(verification).where(eq(verification.value, userId))

/**
 * A link to set a new password. The operator can pass it on, so it works before email is set up.
 * A new link replaces that person's previous one.
 */
export async function createPasswordReset(
  { postgres, auth }: Stores,
  who: { id: string } | { email: string },
): Promise<PasswordResetLink> {
  const user = await postgres.query.user.findFirst({ where: who })
  if (!user) throw new NotFoundError()
  const { internalAdapter } = await auth.$context
  const token = createToken()
  const expiresAt = new Date(Date.now() + RESET_AGE_MS)
  await endPasswordResets(postgres, user.id)
  await internalAdapter.createVerificationValue({
    identifier: identifierOf(token),
    value: user.id,
    expiresAt,
  })
  return { token, expiresAt: expiresAt.getTime() }
}

/** Sends the link by email. Whoever asks never learns whether there is such an account, so nothing here may fail loudly or take longer. */
export async function emailPasswordReset(context: Context, address: string) {
  const { postgres, settings, publicUrl, log } = context
  const sender = await settings.read(EmailSetting)
  const user = await postgres.query.user.findFirst({ where: { email: address.toLowerCase() } })
  if (!sender || !publicUrl || !user || waitForEmail(user.id) > 0) return
  const send = async () => {
    const { token } = await createPasswordReset(context, { id: user.id })
    const url = new URL(`/reset-password/${token}`, publicUrl).href
    await sendEmail(sender, {
      to: user.email,
      id: crypto.randomUUID(),
      ...(await composePasswordResetEmail(url)),
    })
  }
  void send().catch((error) => log.error('Could not send a password reset', { error }))
}

/** Whose account a link is for, so people know whose password they are setting. */
export async function passwordResetOf({ postgres, auth }: Stores, token: string): Promise<PasswordReset> {
  const { internalAdapter } = await auth.$context
  const found = await internalAdapter.findVerificationValue(identifierOf(token))
  const user =
    found && found.expiresAt > new Date()
      ? await postgres.query.user.findFirst({ where: { id: found.value } })
      : undefined
  if (!user) throw new LinkExpiredError()
  return { name: user.name, email: user.email }
}
