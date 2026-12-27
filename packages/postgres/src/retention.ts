import { DEFAULT_RETENTION, type Retention, type TelemetryImport } from '@vitthas/contracts'
import type { Database } from './client'
import { retention, telemetryImport } from './schema'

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
  return rows.map(({ until, importedAt }) => ({ until: until.getTime(), importedAt: importedAt.getTime() }))
}
