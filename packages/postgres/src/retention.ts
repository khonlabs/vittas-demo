import { DEFAULT_RETENTION, type Retention } from '@vitthas/contracts'
import type { Database } from './client'
import { retention } from './schema'

/** What is set in .env wins over what was saved on the page, so the files of an installation can describe it completely. */
export async function readRetention(db: Database, fixed: Partial<Retention> = {}): Promise<Retention> {
  const [saved = DEFAULT_RETENTION] = await db
    .select({
      detailDays: retention.detailDays,
      numberDays: retention.numberDays,
      maxBytes: retention.maxBytes,
    })
    .from(retention)
  const merged = { ...saved, ...fixed }
  // The page refuses this, but .env can still set only one of the two
  return { ...merged, numberDays: Math.max(merged.numberDays, merged.detailDays) }
}

export async function saveRetention(db: Database, values: Retention) {
  await db.insert(retention).values(values).onConflictDoUpdate({ target: retention.id, set: values })
}
