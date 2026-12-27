import { randomInt } from 'node:crypto'
import { composeCodeEmail, sendEmail } from '@vittas/alerts'
import {
  EmailSetting,
  type EmailSettings,
  SIGN_UP_CODE_LENGTH,
  type SignUpCode,
  type SignUpInput,
} from '@vittas/contracts'
import { type Database, hashToken, schema } from '@vittas/postgres'
import { hashPassword } from 'better-auth/crypto'
import { and, eq, gt, lt, sql } from 'drizzle-orm'
import type { Context } from '../context'
import {
  CodeExpiredError,
  CodeNotSentError,
  EmailTakenError,
  SignUpClosedError,
  WrongCodeError,
} from '../errors'
import { insertAccount, isSetUp, lockSetup } from './accounts'

const { emailCode } = schema

const CODE_AGE_MS = 10 * 60_000
/** Anyone can enter someone else's address, so nobody gets more than one email a minute */
const NEXT_CODE_AFTER_MS = 60_000
const MAX_ATTEMPTS = 5

async function sendCode(
  { postgres, log }: Context,
  sender: EmailSettings,
  email: string,
): Promise<SignUpCode> {
  if (await postgres.query.user.findFirst({ where: { email } })) throw new EmailTakenError()
  const code = String(randomInt(10 ** SIGN_UP_CODE_LENGTH)).padStart(SIGN_UP_CODE_LENGTH, '0')
  const now = Date.now()
  const fresh = {
    codeHash: hashToken(code),
    attempts: 0,
    createdAt: new Date(now),
    expiresAt: new Date(now + CODE_AGE_MS),
  }
  await postgres.delete(emailCode).where(lt(emailCode.expiresAt, new Date(now)))
  const saved = await postgres
    .insert(emailCode)
    .values({ email, ...fresh })
    .onConflictDoUpdate({
      target: emailCode.email,
      set: fresh,
      setWhere: lt(emailCode.createdAt, new Date(now - NEXT_CODE_AFTER_MS)),
    })
    .returning({ email: emailCode.email })
  if (saved.length === 0) return { sent: false }
  try {
    await sendEmail(sender, { to: email, id: crypto.randomUUID(), ...(await composeCodeEmail(code)) })
  } catch (error) {
    log.warn('Could not send a sign-up code', { error })
    await postgres.delete(emailCode).where(eq(emailCode.email, email))
    throw new CodeNotSentError()
  }
  return { sent: true }
}

/** Every try counts before it is compared, so many at once don't get more of them. */
async function checkCode(db: Database, email: string, code: string) {
  const [found] = await db
    .update(emailCode)
    .set({ attempts: sql`${emailCode.attempts} + 1` })
    .where(
      and(
        eq(emailCode.email, email),
        lt(emailCode.attempts, MAX_ATTEMPTS),
        gt(emailCode.expiresAt, new Date()),
      ),
    )
    .returning({ codeHash: emailCode.codeHash })
  if (!found) throw new CodeExpiredError()
  if (found.codeHash !== hashToken(code)) throw new WrongCodeError()
}

/**
 * The first account becomes the operator, also while signing up is closed. If two people sign up first at once, only one gets it.
 * Returns whether the code was sent when the address has to be confirmed first. Nothing about the account is saved until then.
 */
export async function signUp(
  context: Context,
  { password, code, ...input }: SignUpInput,
): Promise<SignUpCode | null> {
  const { postgres, settings, allowSignUp } = context
  const email = input.email.toLowerCase()
  if (await isSetUp(postgres)) {
    if (!allowSignUp) throw new SignUpClosedError()
    const sender = await settings.read(EmailSetting)
    if (sender) {
      if (!code) return sendCode(context, sender, email)
      await checkCode(postgres, email, code)
    }
  }
  const passwordHash = await hashPassword(password)
  await postgres.transaction(async (tx) => {
    await lockSetup(tx)
    const isOperator = !(await isSetUp(tx))
    if (!isOperator && !allowSignUp) throw new SignUpClosedError()
    await insertAccount(tx, { ...input, passwordHash, isOperator })
    await tx.delete(emailCode).where(eq(emailCode.email, email))
  })
  return null
}
