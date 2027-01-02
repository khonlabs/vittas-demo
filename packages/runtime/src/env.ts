import { z } from 'zod'

const WebAddressSchema = z.url({
  protocol: /^https?$/,
  error: 'Write an address, such as https://example.com',
})

/** Bun takes any other value for UTC without a word. That is also what it does with an offset, such as +07:00. */
function isTimeZone(name: string) {
  if (/^[+-]/.test(name)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: name })
    return true
  } catch {
    return false
  }
}

/**
 * The variables of all processes, so `migrate` finds a wrong one before the others start.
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
  /** Of alert messages, and of the days that a limit counts. Used by the runtime itself. */
  TZ: z.string().refine(isTimeZone, 'Write the name of a time zone, such as Asia/Bangkok').optional(),

  /** Where the web app listens */
  PORT: z.coerce.number().int().default(3000),
  /** The port that it has outside of its container */
  WEB_PORT: z.coerce.number().int().default(3000),
  /** Whether anyone can create an account. If not, people need an invite link. */
  ALLOW_SIGN_UP: z.stringbool().default(true),

  /** Where the receiver listens. For the web app, the port that it has outside of its container. */
  INGEST_PORT: z.coerce.number().int().default(4318),
  /** One request can have 16 MB, and has to leave something free for the others */
  INGEST_MEMORY_MB: z.coerce.number().int().min(32).default(256),
  TRACE_IDLE_MS: z.coerce.number().int().min(100).default(3_000),
  TRACE_SERVICE_WAIT_MS: z.coerce.number().int().min(100).default(8_000),
  TRACE_MAX_AGE_MS: z.coerce.number().int().min(1_000).default(60_000),

  /** The receiver as seen from the worker, unlike PUBLIC_INGEST_URL, which is shown to users */
  INGEST_URL: z.url().default('http://localhost:4318'),
  /** Where the worker keeps space for when the disk is full. Without it, it keeps none. */
  SPARE_FILE: z.string().optional(),
  /** Where the worker tells Docker whether all jobs are on time. Without it, it doesn't. */
  HEALTH_PORT: z.coerce.number().int().optional(),
})
export type Env = z.infer<typeof EnvSchema>

/** Variables set to an empty value in docker-compose.yml count as not set */
const withoutBlanks = (source: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''))

/** Reads only variables declared in the schema, and stops at startup with the variable name when a value is invalid */
export function readEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = EnvSchema.safeParse(withoutBlanks(source))
  if (!result.success) throw new Error(`Invalid environment variables\n${z.prettifyError(result.error)}`)
  return result.data
}

export const clickHouseOptions = (env: Env) => ({
  url: env.CLICKHOUSE_URL,
  username: env.CLICKHOUSE_USER,
  password: env.CLICKHOUSE_PASSWORD,
  database: env.CLICKHOUSE_DB,
})
