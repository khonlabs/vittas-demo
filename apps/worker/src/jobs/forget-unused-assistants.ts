import { schema } from '@vitthas/postgres'
import { and, lt, notExists, sql } from 'drizzle-orm'
import type { Job } from '../job'

const { oauthAccessToken, oauthClient, oauthClientAssertion, oauthRefreshToken } = schema

/** As long as a refresh token lasts. An assistant that nobody used for that long has to ask for access again anyway. */
const UNUSED_DAYS = 30

/**
 * Deletes expired tokens, then AI assistants without any token left.
 * Assistants register before a user has allowed them, and many do it again each time they connect, so these pile up.
 */
export const forgetUnusedAssistants: Job = {
  name: 'forget-unused-assistants',
  everyMs: 60 * 60_000,
  async run({ postgres, log }) {
    for (const table of [oauthAccessToken, oauthRefreshToken, oauthClientAssertion])
      await postgres.delete(table).where(lt(table.expiresAt, sql`now()`))

    const tokens = postgres
      .select({ id: oauthRefreshToken.id })
      .from(oauthRefreshToken)
      .where(sql`${oauthRefreshToken.clientId} = ${oauthClient.clientId}`)
    const forgotten = await postgres
      .delete(oauthClient)
      .where(
        and(lt(oauthClient.createdAt, sql`now() - make_interval(days => ${UNUSED_DAYS})`), notExists(tokens)),
      )
      .returning({ id: oauthClient.id })
    if (forgotten.length > 0) log.info('Forgot unused AI assistants', { assistants: forgotten.length })
  },
}
