import type { CurrentUser, NewAccountInput } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { eq, sql } from 'drizzle-orm'
import { EmailTakenError } from '../errors'
import { isDuplicate } from '../postgres-errors'
import { endPasswordResets } from './password-reset'

const { account, user } = schema

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** The number of this lock. No other lock in the same database may use it. */
const SETUP_LOCK = 7_301

export const isSetUp = async (db: Pick<Database, 'query'>) =>
  (await db.query.user.findFirst({ columns: { id: true } })) !== undefined

/** Until the transaction ends, nobody else can become the first to set this up */
export const lockSetup = (tx: Transaction) => tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK})`)

type NewAccount = Omit<NewAccountInput, 'password'> & { passwordHash: string; isOperator?: boolean }

/** An account that signs in with email and password. The email is lowercase because Better Auth looks it up that way. */
export async function insertAccount(tx: Transaction, { email, passwordHash, ...input }: NewAccount) {
  const [created] = await tx
    .insert(user)
    .values({ ...input, email: email.toLowerCase() })
    .onConflictDoNothing({ target: user.email })
    .returning({ id: user.id })
  if (!created) throw new EmailTakenError()
  await tx.insert(account).values({
    userId: created.id,
    accountId: created.id,
    providerId: 'credential',
    password: passwordHash,
  })
  return created.id
}

type Profile = { name: string; email: string }

export const updateProfile = (db: Database, { id, email }: CurrentUser, profile: Profile) =>
  db
    .transaction(async (tx) => {
      await tx.update(user).set(profile).where(eq(user.id, id))
      // One of them may be waiting in the old inbox
      if (profile.email !== email) await endPasswordResets(tx, id)
    })
    .catch((error) => {
      throw isDuplicate(error) ? new EmailTakenError() : error
    })
