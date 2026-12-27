import { type ClickHouse, type ClickHouseOptions, connectClickHouse } from '@vittas/clickhouse'
import { connectPostgres, createSettings, type Database, type Settings } from '@vittas/postgres'
import {
  clickHouseOptions,
  createLogger,
  createSealer,
  type Logger,
  parseEnv,
  readEnv,
  readSecret,
} from '@vittas/runtime'
import { z } from 'zod'
import { type Auth, createAuth } from './auth'
import { mcpAddress } from './mcp/address'

/** What every API module shares. Tests pass in their own databases. */
export type Context = {
  postgres: Database
  clickhouse: ClickHouse
  auth: Auth
  settings: Settings
  log: Logger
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

const WebEnvSchema = z.object({
  ALLOW_SIGN_UP: z.stringbool().default(true),
  /** Needed when the OTLP receiver has a different domain than the web app, such as behind a reverse proxy. */
  PUBLIC_INGEST_URL: z.url().optional(),
  INGEST_PORT: z.coerce.number().int().default(4318),
  /** The port this web app has outside of its container */
  WEB_PORT: z.coerce.number().int().default(3000),
})

type IngestAddress = { port: number; publicUrl?: string }

/** Both run on the same machine, so the address that opens the web app also receives traces. Only the port differs. */
export const createIngestEndpoint =
  ({ port, publicUrl }: IngestAddress) =>
  (host: string | null) =>
    publicUrl ?? `http://${host ? new URL(`http://${host}`).hostname : 'localhost'}:${port}`

export async function connectContext(): Promise<Context> {
  const env = readEnv()
  const { ALLOW_SIGN_UP, PUBLIC_INGEST_URL, INGEST_PORT, WEB_PORT } = parseEnv(WebEnvSchema)
  const publicUrl = env.PUBLIC_URL
  const mcpUrl = mcpAddress({ publicUrl, port: WEB_PORT })
  const secret = await readSecret(env)
  const addresses = { postgres: env.DATABASE_URL, clickhouse: clickHouseOptions(env) }
  const postgres = connectPostgres(addresses.postgres)
  return {
    postgres,
    clickhouse: connectClickHouse(addresses.clickhouse),
    addresses,
    auth: createAuth(postgres, { secret, publicUrl, mcpUrl }),
    settings: createSettings(postgres, await createSealer(secret)),
    log: createLogger('web'),
    allowSignUp: ALLOW_SIGN_UP,
    publicUrl,
    mcpUrl,
    ingestEndpoint: createIngestEndpoint({ port: INGEST_PORT, publicUrl: PUBLIC_INGEST_URL }),
  }
}
