import { join } from 'node:path'
import { connectClickHouse } from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import { connectPostgres } from '@vittas/postgres'
import { migratePostgres } from '@vittas/postgres/migrate'
import { clickHouseOptions, createLogger, ensureSecret, readEnv } from '@vittas/runtime'

/** The same place in the repository and in the Docker image */
const PACKAGES = join(import.meta.dir, '../../../packages')

const log = createLogger('migrate')
const env = readEnv()
await ensureSecret(env)

const postgres = connectPostgres(env.DATABASE_URL, { max: 1 })
await migratePostgres(postgres, join(PACKAGES, 'postgres/migrations'))
await postgres.close()

const clickhouse = connectClickHouse(clickHouseOptions(env))
const applied = await migrateClickHouse(clickhouse.client, join(PACKAGES, 'clickhouse/migrations'))
await clickhouse.close()

log.info('Databases are ready', { clickhouse: applied })
