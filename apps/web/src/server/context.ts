import { type ClickHouse, type ClickHouseOptions, connectClickHouse } from '@vittas/clickhouse'
import { connectPostgres, createSettings, type Database, type Settings } from '@vittas/postgres'
import {
  clickHouseOptions,
  createLogger,
  createSealer,
  type Logger,
  readEnv,
  readSecret,
} from '@vittas/runtime'
import { type Auth, createAuth } from './auth'
import { mcpAddress } from './mcp/address'
import { createSelfCheck, type SelfCheck } from './self-check'

/** What every API module shares. Tests pass in their own databases. */
export type Context = {
  postgres: Database
  clickhouse: ClickHouse
  auth: Auth
  settings: Settings
  log: Logger
  /** Whether Vittas itself works */
  selfCheck: SelfCheck
  /** Whether anyone can create an account. If not, people need an invite link. */
  allowSignUp: boolean
  /** An import makes databases of its own on the same servers */
  addresses: { postgres: string; clickhouse: ClickHouseOptions }
  /** The address of the web app behind a reverse proxy. */
  publicUrl?: string
  /** Where AI assistants connect. Missing when this system has no address that OAuth can use. */
  mcpUrl?: string
  /** The address of the OTLP receiver that users put in their app. */
  ingestEndpoint: (host: string | null) => string
}

type IngestAddress = { port: number; publicUrl?: string }

/** Both run on the same machine, so the address that opens the web app also receives traces. Only the port differs. */
export const createIngestEndpoint =
  ({ port, publicUrl }: IngestAddress) =>
  (host: string | null) =>
    publicUrl ?? `http://${host ? new URL(`http://${host}`).hostname : 'localhost'}:${port}`

export async function connectContext(): Promise<Context> {
  const env = readEnv()
  const publicUrl = env.PUBLIC_URL
  const mcpUrl = mcpAddress({ publicUrl, port: env.WEB_PORT })
  const secret = await readSecret(env)
  const addresses = { postgres: env.DATABASE_URL, clickhouse: clickHouseOptions(env) }
  const postgres = connectPostgres(addresses.postgres)
  const clickhouse = connectClickHouse(addresses.clickhouse)
  const log = createLogger('web')
  return {
    postgres,
    clickhouse,
    log,
    selfCheck: createSelfCheck({ postgres, clickhouse, log }),
    addresses,
    auth: createAuth(postgres, { secret, publicUrl, mcpUrl }),
    settings: createSettings(postgres, await createSealer(secret)),
    allowSignUp: env.ALLOW_SIGN_UP,
    publicUrl,
    mcpUrl,
    ingestEndpoint: createIngestEndpoint({ port: env.INGEST_PORT, publicUrl: env.PUBLIC_INGEST_URL }),
  }
}
