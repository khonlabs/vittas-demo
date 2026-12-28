import { type SQL, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import type { Database } from './client'

/* Moves rows between databases as JSON that PostgreSQL writes and reads itself, so a time keeps its microseconds. */

const BATCH = 1000

type Executor = Pick<Database, 'execute'>

type ReadOptions = {
  /** Leave it out for all rows */
  where?: SQL
  /** Columns that get the same value in every row, by their name in the database */
  replaced?: Record<string, string | null>
}

/** Rows as lines of JSON. It needs a transaction, because they are read little by little. */
export async function* readRows(
  tx: Executor,
  table: PgTable,
  { where = sql`true`, replaced = {} }: ReadOptions = {},
): AsyncGenerator<string[]> {
  await tx.execute(
    sql`declare rows_to_move no scroll cursor for
        select (to_jsonb(t) || ${JSON.stringify(replaced)}::text::jsonb)::text as line
        from (select * from ${table} where ${where}) t`,
  )
  while (true) {
    const rows: { line: string }[] = await tx.execute(sql`fetch ${sql.raw(String(BATCH))} from rows_to_move`)
    if (rows.length > 0) yield rows.map((row) => row.line)
    if (rows.length < BATCH) break
  }
  await tx.execute(sql`close rows_to_move`)
}

type WriteOptions = {
  /** Leaves rows alone that are there already, where it is an error otherwise */
  skipExisting?: boolean
}

/** `table` can also be a name, for a table that an older version had. */
export async function writeRows(
  db: Executor,
  table: PgTable | string,
  lines: string[],
  { skipExisting = false }: WriteOptions = {},
) {
  const target: SQL = typeof table === 'string' ? sql`${sql.identifier(table)}` : sql`${table}`
  for (let start = 0; start < lines.length; start += BATCH) {
    const rows = `[${lines.slice(start, start + BATCH).join()}]`
    await db.execute(
      sql`insert into ${target} select * from json_populate_recordset(null::${target}, ${rows}::text::json)
          ${skipExisting ? sql`on conflict do nothing` : sql.empty()}`,
    )
  }
}
