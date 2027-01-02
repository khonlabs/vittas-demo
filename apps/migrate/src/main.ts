import { join } from 'node:path'
import { connectClickHouse, NO_TIME_LIMIT } from '@vittas/clickhouse'
import { migrateClickHouse } from '@vittas/clickhouse/migrate'
import { connectPostgres } from '@vittas/postgres'
import { migratePostgres, waitForTurn } from '@vittas/postgres/migrate'
import { clickHouseOptions, createLogger, ensureSecret, readEnv } from '@vittas/runtime'

/** The same place in the repository and in the Docker image */
const PACKAGES = join(import.meta.dir, '../../../packages')

const log = createLogger('migrate')
const env = readEnv()
await ensureSecret(env)

// A migration of a large table may take long
const postgres = connectPostgres(env.DATABASE_URL, { max: 1, statementTimeoutMs: 0 })
await waitForTurn(postgres)
await migratePostgres(postgres, join(PACKAGES, 'postgres/migrations'))

const clickhouse = connectClickHouse(clickHouseOptions(env), NO_TIME_LIMIT)
const applied = await migrateClickHouse(clickhouse.client, join(PACKAGES, 'clickhouse/migrations'))
await clickhouse.close()
await postgres.close()

log.info('Databases are ready', { clickhouse: applied })
