import { z } from 'zod'

const WebAddressSchema = z.url({
  protocol: /^https?$/,
  error: 'Write an address, such as https://example.com',
})

/**
 * The defaults match the databases in docker-compose.dev.yml, so a developer machine needs no .env file.
 * For real use, docker-compose.yml sets everything.
 */
const EnvSchema = z.object({
  DATABASE_URL: z.url().default('postgres://vittas:vittas@localhost:5432/vittas'),
  CLICKHOUSE_URL: z.url().default('http://localhost:8123'),
  CLICKHOUSE_USER: z.string().default('vittas'),
  CLICKHOUSE_PASSWORD: z.string().default('vittas'),
  CLICKHOUSE_DB: z.string().default('vittas'),
  /** The address users open. Required behind HTTPS and used for links in alert messages. */
  PUBLIC_URL: WebAddressSchema.transform((address) => new URL(address).origin).optional(),
  /** Needed when the receiver has another domain than the web app, such as behind a reverse proxy. It can have a path. */
  PUBLIC_INGEST_URL: WebAddressSchema.transform((address) => address.replace(/\/+$/, '')).optional(),
  /** Can be set by hand. Otherwise `migrate` generates one in SECRET_FILE. */
  VITTAS_SECRET: z.string().min(32).optional(),
  SECRET_FILE: z.string().default('/data/secret'),
})
export type Env = z.infer<typeof EnvSchema>

/** Variables set to an empty value in docker-compose.yml count as not set */
const withoutBlanks = (source: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''))

/** Reads only variables declared in the schema, and stops at startup with the variable name when a value is invalid */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
) {
  const result = schema.safeParse(withoutBlanks(source))
  if (!result.success) throw new Error(`Invalid environment variables\n${z.prettifyError(result.error)}`)
  return result.data
}

export const readEnv = (source?: Record<string, string | undefined>): Env => parseEnv(EnvSchema, source)

export const clickHouseOptions = (env: Env) => ({
  url: env.CLICKHOUSE_URL,
  username: env.CLICKHOUSE_USER,
  password: env.CLICKHOUSE_PASSWORD,
  database: env.CLICKHOUSE_DB,
})
