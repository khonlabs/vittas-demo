import type { SamplingPolicy } from '@vittas/contracts'
import { DEFAULT_SAMPLING_POLICY } from '@vittas/contracts'
import { type Database, hashToken, schema } from '@vittas/postgres'
import type { Logger } from '@vittas/runtime'
import { eq } from 'drizzle-orm'
import { RecentMap } from './recent-map'

/** Revoking a key or changing the sampling policy takes effect within this time */
const TTL_MS = 30_000
/** Has to be shorter than the time an SDK waits for an answer, usually 10 seconds */
const LOOKUP_TIMEOUT_MS = 3_000
/** Stops someone who keeps sending random wrong keys from filling the memory */
const MAX_REMEMBERED = 10_000

type KeyOwner = { projectId: string; policy: SamplingPolicy }

const timeout = (ms: number) =>
  new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error(`PostgreSQL did not answer within ${ms} ms`)), ms).unref(),
  )

/** Finds the project of an API key without asking PostgreSQL every time an SDK sends data */
export function createKeyResolver(db: Database, log: Logger) {
  /** Only another good key can push out a good one. Otherwise anyone could lock apps out with wrong keys while the database is down. */
  const good = new RecentMap<{ owner: KeyOwner; expiresAt: number }>(MAX_REMEMBERED)
  /** Wrong keys, and every key that is being looked up */
  const asked = new RecentMap<{ answer: Promise<KeyOwner | null>; expiresAt: number }>(MAX_REMEMBERED)
  const policies = new Map<string, SamplingPolicy>()

  async function lookup(keyHash: string): Promise<KeyOwner | null> {
    const found = await db.query.apiKey.findFirst({
      where: { keyHash, revokedAt: { isNull: true } },
      columns: { id: true, projectId: true },
      with: { samplingPolicy: { columns: { keepErrors: true, slowMs: true, baselinePercent: true } } },
    })
    if (!found) return null
    await db.update(schema.apiKey).set({ lastUsedAt: new Date() }).where(eq(schema.apiKey.id, found.id))
    policies.set(found.projectId, found.samplingPolicy)
    return { projectId: found.projectId, policy: found.samplingPolicy }
  }

  async function check(keyHash: string, expiresAt: number) {
    const before = good.get(keyHash)?.owner
    try {
      const owner = await Promise.race([lookup(keyHash), timeout(LOOKUP_TIMEOUT_MS)])
      if (!owner) {
        good.delete(keyHash)
        return null
      }
      good.set(keyHash, { owner, expiresAt })
      asked.delete(keyHash)
      return owner
    } catch (error) {
      // It was not wrong, so the next request looks it up again
      asked.delete(keyHash)
      if (!before) throw error
      log.warn('Could not check the API key, using the previous result for now', { error })
      good.set(keyHash, { owner: before, expiresAt })
      return before
    }
  }

  return {
    async resolve(key: string, now = Date.now()) {
      const keyHash = hashToken(key)
      const known = good.get(keyHash)
      if (known && known.expiresAt > now) return known.owner
      const before = asked.get(keyHash)
      if (before && before.expiresAt > now) return before.answer
      const expiresAt = now + TTL_MS
      const answer = check(keyHash, expiresAt)
      asked.set(keyHash, { answer, expiresAt })
      return answer
    },
    policyOf: (projectId: string) => policies.get(projectId) ?? DEFAULT_SAMPLING_POLICY,
  }
}
export type KeyResolver = ReturnType<typeof createKeyResolver>
