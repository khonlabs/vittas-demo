import { FastifyOtelInstrumentation } from '@fastify/otel'
import { type ReadableSpan, TracerProvider } from '@opentelemetry/sdk-trace'
import { vittas } from '@vittas/fastify'
import fastify from 'fastify'

/** An app that measures itself with the plugin of Fastify, which Sentry has a copy of */

const finished: ReadableSpan[] = []
const own = new FastifyOtelInstrumentation({ registerOnInitialization: true })
own.setTracerProvider(
  new TracerProvider({
    spanProcessors: [
      {
        onStart() {},
        onEnd: (span) => void finished.push(span),
        forceFlush: async () => {},
        shutdown: async () => {},
      },
    ],
  }),
)

const app = vittas(fastify())
app.addHook('onRequest', async function checkSession() {})
await app.register(async function orders(plugin) {
  plugin.addHook('preHandler', async function loadCustomer() {})
  plugin.get('/', async function showOrders() {
    return 'ok'
  })
})
/** What the requests before this one have made */
app.get('/finished', async () => finished.map((span) => span.attributes['hook.callback.name']))
await app.listen({ port: Number(process.env.PORT) })
console.log('listening')
