import { schema } from '@vitthas/postgres'
import { lt, sql } from 'drizzle-orm'
import type { Job } from '../job'

const { shareLink } = schema

/** Deletes the copies behind public links that expired. The links already stopped working. */
export const forgetExpiredShares: Job = {
  name: 'forget-expired-shares',
  everyMs: 60 * 60_000,
  async run({ postgres, log }) {
    const forgotten = await postgres
      .delete(shareLink)
      .where(lt(shareLink.expiresAt, sql`now()`))
      .returning({ id: shareLink.id })
    if (forgotten.length > 0) log.info('Deleted expired public links', { links: forgotten.length })
  },
}
