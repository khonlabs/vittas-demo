import { join } from 'node:path'
import { connectClickHouse } from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import {
  connectPostgres,
  createOrganization,
  createProject,
  createSettings,
  type Database,
  schema,
} from '@vittas/postgres'
import { migratePostgres } from '@vittas/postgres/migrate'
import { createSealer } from '@vittas/runtime'
import { eq, sql } from 'drizzle-orm'

const packages = join(import.meta.dir, '../..')
const MIGRATIONS = {
  postgres: join(packages, 'postgres/migrations'),
  clickhouse: join(packages, 'clickhouse/migrations'),
}
const POSTGRES = 'postgres://vittas:vittas@localhost:5432'
/** Shared by tests that sign in or open encrypted settings */
export const TEST_SECRET = 'integration-test-secret-0123456789'
const CLICKHOUSE = { url: 'http://localhost:8123', username: 'vittas', password: 'vittas' }

/**
 * Real, empty databases for one integration test file. Run `bun run infra` first.
 * Each file gets its own database, so files run in parallel and never touch your development data.
 * Other `migrations` give databases of an older version.
 */
export async function createTestDatabases({ migrations = MIGRATIONS } = {}) {
  const name = `test_${crypto.randomUUID().replaceAll('-', '')}`
  const adminPostgres = connectPostgres(`${POSTGRES}/vittas`, { max: 1 })
  const adminClickHouse = connectClickHouse({ ...CLICKHOUSE, database: 'default' })
  await Promise.all([
    adminPostgres.execute(sql.raw(`CREATE DATABASE ${name}`)),
    adminClickHouse.client.command({ query: `CREATE DATABASE ${name}` }),
  ])

  const addresses = { postgres: `${POSTGRES}/${name}`, clickhouse: { ...CLICKHOUSE, database: name } }
  const postgres = connectPostgres(addresses.postgres)
  const clickhouse = connectClickHouse(addresses.clickhouse)
  await Promise.all([
    migratePostgres(postgres, migrations.postgres),
    migrateClickHouse(clickhouse.client, migrations.clickhouse),
  ])

  return {
    name,
    postgres,
    clickhouse,
    addresses,
    settings: createSettings(postgres, await createSealer(TEST_SECRET)),
    /** For a separate process that needs the same databases */
    env: { DATABASE_URL: addresses.postgres, CLICKHOUSE_DB: name, VITTAS_SECRET: TEST_SECRET },
    async drop() {
      await Promise.all([postgres.close(), clickhouse.close()])
      await Promise.all([
        adminPostgres.execute(sql.raw(`DROP DATABASE ${name} WITH (FORCE)`)),
        adminClickHouse.client.command({ query: `DROP DATABASE ${name}` }),
      ])
      await Promise.all([adminPostgres.close(), adminClickHouse.close()])
    },
  }
}

/** Owned by the operator, so it can send to servers of a test. They get no alert emails, so a test only counts the people it adds. */
export async function createTestOrganization(postgres: Database, name = 'Test') {
  const operator = { name: 'Operator', email: 'operator@example.com', isOperator: true }
  const [owner] = await postgres
    .insert(schema.user)
    .values(operator)
    .onConflictDoUpdate({ target: schema.user.email, set: operator })
    .returning()
  const created = await createOrganization(postgres, { name, ownerId: owner!.id })
  await postgres
    .update(schema.organizationMember)
    .set({ alertEmails: false })
    .where(eq(schema.organizationMember.userId, owner!.id))
  return created
}

/** A project in the first organization. Creates the organization when the test has no users. */
export async function createTestProject(postgres: Database, name = 'Shop') {
  const existing = await postgres.query.organization.findFirst({ orderBy: { createdAt: 'asc' } })
  const { id: organizationId } = existing ?? (await createTestOrganization(postgres))
  return createProject(postgres, { organizationId, name })
}
