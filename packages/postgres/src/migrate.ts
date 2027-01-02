import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/bun-sql/postgres/migrator'
import type { Database } from './client'

/**
 * Two can start at the same time, such as when somebody runs `docker compose up` twice. The second one waits here until the
 * connection of the first one closes. It needs a pool with a single connection, because that one holds the lock.
 */
export async function waitForTurn(db: Database) {
  await db.execute(sql`select pg_advisory_lock(hashtext('vittas migrate'))`)
}

export const migratePostgres = (db: Database, migrationsFolder: string) => migrate(db, { migrationsFolder })

/** The names of the migrations that made this database, in order */
export async function appliedMigrations(db: Pick<Database, 'execute'>) {
  const rows: { name: string }[] = await db.execute(
    sql`select name from drizzle.__drizzle_migrations order by name`,
  )
  return rows.map((row) => row.name)
}
