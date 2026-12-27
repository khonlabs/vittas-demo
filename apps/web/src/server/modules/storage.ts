import { diskOf, storedParts } from '@vitthas/clickhouse'
import { RetentionSchema, StorageSchema } from '@vitthas/contracts'
import { readRetention, readTelemetryImports, saveRetention } from '@vitthas/postgres'
import { Elysia } from 'elysia'
import type { Context } from '../context'
import { guards } from '../guards'

/** How long the whole installation keeps telemetry. The worker deletes the rest, and reads this every time it does. */
export const storage = (context: Context) => {
  const { postgres, clickhouse } = context
  return new Elysia({ name: 'storage', prefix: '/settings/storage' })
    .use(guards(context))
    .get('/', { operator: true, response: StorageSchema }, async () => {
      const [retention, imports, parts, disk] = await Promise.all([
        readRetention(postgres),
        readTelemetryImports(postgres),
        storedParts(clickhouse),
        diskOf(clickhouse),
      ])
      return { retention, imports, at: Date.now(), parts, disk }
    })
    .put('/', { operator: true, body: RetentionSchema }, async ({ body, status }) => {
      await saveRetention(postgres, body)
      return status(204)
    })
}
