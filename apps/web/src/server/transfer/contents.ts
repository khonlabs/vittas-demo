import { type ClickHouse, count, longList, rawAs, TELEMETRY_TABLES } from '@vittas/clickhouse'
import type { ExportContents } from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { EmptyFilter } from 'drizzle-orm'

type Stores = { postgres: Pick<Database, 'query' | '$count'>; clickhouse: ClickHouse }

/** One organization, or only one project of it */
export type ExportTarget = { organizationId: string; projectId?: string }

async function telemetryOf({ client, query }: ClickHouse, projectIds: string[]) {
  const [period, ...counts] = await Promise.all([
    query
      .table('requests')
      .select([
        count('requests'),
        rawAs<number, 'first'>('toUnixTimestamp64Milli(min(start_time))', 'first'),
        rawAs<number, 'last'>('toUnixTimestamp64Milli(max(start_time))', 'last'),
      ])
      .where(longList('project_id', 'in', projectIds))
      .execute(),
    ...TELEMETRY_TABLES.map(async (table) => {
      const rows = await client.query({
        query: `SELECT count() AS records FROM ${table} WHERE project_id IN {projectIds: Array(UUID)}`,
        query_params: { projectIds },
        format: 'JSONEachRow',
      })
      return (await rows.json<{ records: number }>())[0]!.records
    }),
  ])
  const { requests, first, last } = period[0]!
  return {
    records: counts.reduce((sum, records) => sum + records, 0),
    from: requests ? first : null,
    to: requests ? last : null,
  }
}

type Options = {
  /** False leaves out traces, logs and metrics */
  telemetry: boolean
  /** Everything in this installation without it */
  target?: ExportTarget
}

/** What an export has inside. Sample data only comes with a whole installation, because anyone can create it again. */
export async function contentsOf(
  { postgres, clickhouse }: Stores,
  { telemetry, target }: Options,
): Promise<ExportContents> {
  const [organizations, accounts] = await Promise.all([
    postgres.query.organization.findMany({
      columns: { id: true, name: true },
      where: { id: target ? target.organizationId : EmptyFilter },
      with: {
        projects: {
          columns: { id: true, name: true },
          where: target ? { id: target.projectId ?? EmptyFilter, sample: { isNull: true } } : {},
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
    }),
    target ? 0 : postgres.$count(schema.user),
  ])
  const projectIds = organizations.flatMap(({ projects }) => projects.map(({ id }) => id))
  return { organizations, accounts, telemetry: telemetry ? await telemetryOf(clickhouse, projectIds) : null }
}
