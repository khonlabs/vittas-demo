import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { context, metrics, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { ConsoleSpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import { setRoute, start, startStep, traceCall } from '@vittas/sdk'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

if (process.env.OWN_PROVIDER) {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  trace.setGlobalTracerProvider(
    new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() })],
    }),
  )
}
if (process.env.BROKEN_CONSOLE)
  console.warn = () => {
    throw new Error('no console here')
  }
// Where the SDK cannot find `pg`, as with pnpm when only an ORM depends on it
if (process.env.HIDDEN_DRIVER) process.argv[1] = '/elsewhere/server.js'
start('nestjs')
if (process.env.OWN_SIGNAL_HANDLER) {
  process.on('SIGTERM', async () => {
    await wait(500)
    console.log('database closed')
    process.exit(3)
  })
}
if (process.env.SILENT_GAUGE)
  metrics
    .getMeter('shop')
    .createObservableGauge('queue.length')
    .addCallback(() => new Promise(() => {}))
// Like TypeORM, which asks for its driver when it first connects
if (process.env.LATE_DRIVER) console.log(`Pool is a ${typeof createRequire(import.meta.url)('pg').Pool}`)
// Like an app that asks a vault for the address of its database
if (process.env.LATE_DATABASE) {
  process.env.DATABASE_URL = process.env.LATE_DATABASE
  console.log(`Bun.sql connects to ${Bun.sql.options.hostname}`)
}
function placeOrder() {
  console.trace('placing an order')
}
if (process.env.PRINTS_TRACE) placeOrder()

async function reachDatabase() {
  const { default: pg } = await import('pg')
  // Nothing answers there, and trying is enough for a step
  await new pg.Client({ host: '127.0.0.1', port: 1, user: 'nobody' }).connect().catch(() => {})
}

const server = createServer((_, response) => {
  setRoute('/')
  if (process.env.NEVER_ANSWERS) return console.log('received')
  const handle = () =>
    traceCall(startStep({ name: 'handler', layer: 'handler', native: 'test' }), async () => {
      if (process.env.HIDDEN_DRIVER) await reachDatabase()
      response.end('ok')
    })
  if (!process.env.OWN_PROVIDER) return handle()
  trace.getTracer('app').startActiveSpan('request', (span) => {
    void handle()
    span.end()
  })
}).listen(Number(process.env.PORT), () => console.log('listening'))
if (process.env.CLOSES_SERVER)
  process.on('SIGTERM', () =>
    server.close(() => {
      if (process.env.CLOSES_SERVER === 'and exits') process.exit(0)
    }),
  )
