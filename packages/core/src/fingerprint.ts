import { createHash } from 'node:crypto'
import type { Grouping, StackFrame } from '@vittas/contracts'
import { normalizeMessage } from './message'
import type { Source } from './source'

export const shortHash = (parts: string[]) =>
  createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)

/** Longer messages usually have user data at the end */
const MAX_MESSAGE = 1_000

/** Code shared by many parts, such as an HTTP client. Failing here does not say who has the problem. */
const SHARED_CODE = /(?:^|\/)(?:libs?|utils?|common|shared|helpers?)(?:\/|$)/

/**
 * No connection could be had, as each driver and database says it. The code that asked for one is not at fault,
 * so one outage or one full pool is one issue however many places and routes run into it.
 */
const NO_CONNECTION = new RegExp(
  `^(?:${[
    // Node.js, undici, postgres.js and Bun name the address
    String.raw`(?:connect|getaddrinfo) E[A-Z_]+ \S`,
    String.raw`Connect Timeout Error \(attempted address`,
    String.raw`write CONNECT_TIMEOUT \S`,
    String.raw`Failed to connect to \S+:\d+$`,
    'Connection timeout after ',
    // pg and pg-pool
    'timeout exceeded when trying to connect$',
    'Connection terminated (?:unexpectedly|due to connection timeout)$',
    // PostgreSQL, which Java's driver puts a word before, and MySQL
    '(?:FATAL: )?sorry, too many clients already$',
    '(?:FATAL: )?remaining connection slots are reserved for ',
    '(?:FATAL: )?the database system is (?:starting up|shutting down|in recovery mode)$',
    '(?:FATAL: )?terminating connection due to administrator command$',
    'Too many connections$',
    // Knex and ioredis
    'Knex: Timeout acquiring a connection',
    'Reached the max retries per request limit ',
    // Go, whose HTTP client says the address first, then pgx and go-redis
    String.raw`(?:\w+ "[^"]*": )?dial (?:tcp|udp|unix)[: ]`,
    'failed to connect to `',
    'redis: connection pool timeout$',
    // Java, as its SDK completes the message with the address, then HikariCP and the driver of MySQL
    '(?:Connection refused|Connect timed out|HTTP connect timed out|No route to host|Could not connect)',
    String.raw`Unknown host: \S`,
    String.raw`\S+ - Connection is not available, request timed out after `,
    String.raw`Communications link failure\b`,
    // Python, whose SDK completes the message in the same way, then what others send: psycopg, SQLAlchemy, redis-py,
    // HTTPX and the drivers of MySQL
    String.raw`(?:connection failed: )?connection to server at "`,
    "couldn't get a connection after ",
    String.raw`QueuePool limit of size \d+ overflow \d+ reached, `,
    String.raw`\[Errno -?\d+\] (?:Connection refused|Connect call failed|No route to host|Name or service not known)`,
    String.raw`Error -?\d+ connecting to `,
    'Timeout connecting to server$',
    'All connection attempts failed$',
    String.raw`\((?:1040|2002|2003), `,
    // PDO has the number of the error in brackets when it could not connect. 08 is a lost connection and 57P a
    // database that is stopping or starting. Then MySQL, PostgreSQL, the client of Redis and curl.
    String.raw`SQLSTATE\[\w+\] \[\d+\] `,
    String.raw`SQLSTATE\[(?:08|57P)\w+\]: `,
    String.raw`SQLSTATE\[HY000\]: General error: (?:2006|2013|7 server closed|7 no connection)\b`,
    'php_network_getaddresses: ',
    String.raw`cURL error (?:6|7|28: (?:Connection|Resolving|Failed to connect))\b`,
    // .NET, whose HTTP client has the address at the end, then Npgsql, MySqlConnector, SqlClient, the clients of Redis,
    // RabbitMQ and MongoDB
    String.raw`(?:Name or service not known|Resource temporarily unavailable|No such host is known\.?)(?: \(|$)`,
    'The connection pool has been exhausted, ',
    'Unable to connect to any of the specified MySQL hosts',
    String.raw`Connect Timeout expired\.`,
    'A network-related or instance-specific error occurred while establishing a connection to SQL Server',
    String.raw`Timeout expired\. +The timeout period elapsed prior to obtaining a connection from the pool`,
    'It was not possible to connect to the redis server',
    'UnableToConnect on ',
    'The message timed out in the backlog attempting to send because no connection became available',
    'No connection (?:is active/available|\\([^)]*\\) is active/available) to service this operation',
    'None of the specified endpoints were reachable$',
    'Connection failed, host ',
    String.raw`A timeout occurred after \S+ selecting a server$`,
  ].join('|')})`,
)

/** The same file before and after a build, including files whose names end with a hash of each build */
const sourceName = (file: string) =>
  file
    .replace(/^(?:src|dist|build)\//, '')
    .replace(/\.(?:[cm]?[jt]sx?|py)$/, '')
    .replace(/-(?=[\w-]*[A-Z0-9])[\w-]{8}$/, '')

/** What reading JSON fails with, in JavaScript and in Python */
const BROKEN_DATA = new Set(['SyntaxError', 'json.decoder.JSONDecodeError'])

type Failure = {
  type: string
  message: string
  stack: StackFrame[]
  /** The route that was running. Null when it happened outside a request. */
  route: string | null
}

/**
 * It happened in the topmost app function. For shared code, follow the callers until one is found.
 * Line numbers and further callers are left out, so editing other code or calling from elsewhere is still the same issue.
 */
function placeOf(stack: StackFrame[]) {
  const place: string[] = []
  for (const frame of stack) {
    // Anonymous callbacks cannot be told apart, so use the function around them
    if (!frame.inApp || frame.fn === '<anonymous>') continue
    const file = sourceName(frame.file)
    const name = `${frame.fn} @ ${file}`
    if (!place.includes(name)) place.push(name)
    if (!SHARED_CODE.test(file)) return { place, found: true }
  }
  return { place, found: false }
}

/** What decides that it is the same issue. The UI shows it, so users can check the grouping themselves. */
export function groupingOf({ type, message, stack, route }: Failure): Grouping {
  const text = normalizeMessage(message.slice(0, MAX_MESSAGE))
  if (NO_CONNECTION.test(message)) return { type, message: text, place: [], route: null }
  const { place, found } = placeOf(stack)
  const where = { place, route: found ? null : route }
  // The message depends on the data being read, so one place in the code gives endless messages
  const readsData = BROKEN_DATA.has(type) && (found || route !== null)
  return { type, message: readsData ? null : text, ...where }
}

/**
 * Includes the service and the environment, because each one is deployed and fixed separately.
 * So an error that is known on staging is a new one when it reaches production.
 */
export const fingerprintOf = (
  { service, environment }: Pick<Source, 'service' | 'environment'>,
  { type, message, place, route }: Grouping,
) => shortHash([environment, service, type, message ?? '', ...place, route ?? ''])
