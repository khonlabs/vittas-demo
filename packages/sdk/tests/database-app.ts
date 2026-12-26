import { createServer } from 'node:http'
import { setRoute, start, startStep, traceCall } from '@vitthas/sdk'
import pg from 'pg'
import postgres from 'postgres'

start('nestjs')

const url = process.env.DATABASE_URL!
type Query = (sql: string, values?: unknown[]) => Promise<unknown>

const pool = new pg.Pool({ connectionString: url, max: 1 })
const postgresJs = postgres(url, { max: 1 })
const clients: Record<string, Query> = {
  pg: (sql, values) => pool.query(sql, values),
  'postgres.js': (sql, values) => postgresJs.unsafe(sql, values as string[]),
}
if (typeof Bun !== 'undefined') {
  const bun = new Bun.SQL(url, { max: 1 })
  clients['Bun.sql'] = (sql, values) => bun.unsafe(sql, values)
}

async function placeOrder(query: Query) {
  await query(`SELECT oid FROM pg_class WHERE relname = 'secret' AND oid <> $1`, [7])
  await query('SELECT * FROM missing_table')
}

/** Two transactions want the only connection of a pool, for long enough to be seen */
const transactions: Record<string, () => Promise<unknown>> = {
  pg: async () => {
    const client = await pool.connect()
    await client.query('SELECT pg_sleep(2.5)').finally(() => client.release())
  },
  'postgres.js': () => postgresJs.begin((sql) => sql`SELECT pg_sleep(2.5)`),
}
if (typeof Bun !== 'undefined') {
  const bun = new Bun.SQL(url, { max: 1 })
  transactions['Bun.sql'] = () => bun.begin((sql) => sql`SELECT pg_sleep(2.5)`)
}

createServer(async (request, response) => {
  const [client = '', busy] = decodeURIComponent(request.url!.slice(1)).split('/')
  if (busy) {
    setRoute('/:client/busy')
    await Promise.all([transactions[client]!(), transactions[client]!()])
    return response.end()
  }
  setRoute('/:client')
  const step = startStep({ name: 'placeOrder', layer: 'handler', native: 'test' })
  await traceCall(step, () => placeOrder(clients[client]!)).catch(() => {
    response.statusCode = 500
  })
  response.end()
}).listen(Number(process.env.PORT), () => console.log('listening'))
