import { readTelemetry, TELEMETRY_TABLES } from '@vittas/clickhouse'
import { appliedMigrations as appliedToClickHouse } from '@vittas/clickhouse/migrate'
import type { ExportContents, ExportInput, ExportManifest } from '@vittas/contracts'
import { readRows } from '@vittas/postgres'
import { appliedMigrations as appliedToPostgres } from '@vittas/postgres/migrate'
import { getTableName } from 'drizzle-orm'
import type { Context } from '../context'
import { type Entry, sealArchive } from './archive'
import { contentsOf, type ExportTarget } from './contents'
import { COPIED_TABLES, rowsOf, selectionOf } from './tables'

const NEW_LINE = 10

/** Parts of a table are numbered, so no part has to be larger than memory allows */
const partOf = async (folder: string, part: number, rows: Uint8Array | string): Promise<Entry> => ({
  name: `${folder}/${String(part).padStart(5, '0')}.jsonl.zst`,
  bytes: await Bun.zstdCompress(rows),
})

function linesIn(rows: Buffer) {
  let lines = 0
  for (let at = rows.indexOf(NEW_LINE); at !== -1; at = rows.indexOf(NEW_LINE, at + 1)) lines++
  return lines
}

const rowsIn = (contents: ExportContents, target?: ExportTarget) =>
  target ? rowsOf(selectionOf(contents, !target.projectId)) : COPIED_TABLES.map((table) => ({ table }))

/** Everything from PostgreSQL at one moment. It is small next to the telemetry, so it is all read before the download starts. */
const snapshotOf = ({ postgres, clickhouse, auth }: Context, telemetry: boolean, target?: ExportTarget) =>
  postgres.transaction(
    async (tx) => {
      const { secret } = await auth.$context
      const contents = await contentsOf({ postgres: tx, clickhouse }, { telemetry, target })
      const manifest: ExportManifest = {
        // The secret of an installation is not for the people of one organization
        ...(target ? { format: 2 } : { format: 1, secret }),
        createdAt: Date.now(),
        migrations: {
          postgres: await appliedToPostgres(tx),
          clickhouse: await appliedToClickHouse(clickhouse.client),
        },
        contents,
      }
      const entries: Entry[] = []
      for (const { table, ...options } of rowsIn(contents, target)) {
        let part = 1
        for await (const lines of readRows(tx, table, options))
          entries.push(await partOf(`postgres/${getTableName(table)}`, part++, lines.join('\n')))
      }
      return { manifest, entries }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )

type Export = ExportInput & {
  /** The whole installation without it */
  target?: ExportTarget
}

/** One encrypted file. `onRecords` hears how much telemetry was added. */
export async function createExport(
  context: Context,
  { password, telemetry, target }: Export,
  onRecords: (records: number) => void = () => {},
) {
  const { manifest, entries } = await snapshotOf(context, telemetry, target)

  async function* archive(): AsyncGenerator<Entry> {
    yield { name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest)) }
    yield* entries
    if (!telemetry) return
    for (const { projects } of manifest.contents.organizations)
      for (const { id } of projects)
        for (const table of TELEMETRY_TABLES) {
          let part = 1
          for await (const rows of readTelemetry(context.clickhouse, table, id)) {
            yield await partOf(`clickhouse/${id}/${table}`, part++, rows)
            onRecords(linesIn(rows))
          }
        }
  }
  return { manifest, file: await sealArchive(password, archive()) }
}
