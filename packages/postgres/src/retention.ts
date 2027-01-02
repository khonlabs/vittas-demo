import {
  DEFAULT_RETENTION,
  type EarlyDeletion,
  type Retention,
  type TelemetryImport,
} from '@vittas/contracts'
import { gt, max, sql, sum } from 'drizzle-orm'
import type { Database } from './client'
import { earlyDeletion, retention, telemetryImport } from './schema'

export async function readRetention(db: Database): Promise<Retention> {
  const [saved] = await db
    .select({
      detailDays: retention.detailDays,
      numberDays: retention.numberDays,
      maxBytes: retention.maxBytes,
    })
    .from(retention)
  return saved ?? DEFAULT_RETENTION
}

export async function saveRetention(db: Database, values: Retention) {
  await db.insert(retention).values(values).onConflictDoUpdate({ target: retention.id, set: values })
}

export async function readTelemetryImports(db: Database): Promise<TelemetryImport[]> {
  const rows = await db.select().from(telemetryImport)
  return rows.map(({ projects, importedAt }) => ({ projects, importedAt: importedAt.getTime() }))
}

export async function saveEarlyDeletion(db: Database, { before, bytes }: Omit<EarlyDeletion, 'at'>) {
  await db.insert(earlyDeletion).values({ before: new Date(before), bytes })
}

export async function readEarlyDeletion(db: Database): Promise<EarlyDeletion | null> {
  const [found] = await db
    .select({
      at: max(earlyDeletion.createdAt),
      before: max(earlyDeletion.before),
      bytes: sum(earlyDeletion.bytes).mapWith(Number),
    })
    .from(earlyDeletion)
    .where(gt(earlyDeletion.createdAt, sql`now() - interval '30 days'`))
  if (!found?.at || !found.before || !found.bytes) return null
  return { at: found.at.getTime(), before: found.before.getTime(), bytes: found.bytes }
}
