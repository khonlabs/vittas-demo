/**
 * Runs the same shop in every language with an SDK, triggers errors with known causes, and saves what the receiver makes of them.
 * Every app runs in two versions installed in different places, because editing other code or moving machines must not split a group.
 *
 *   bun run capture:languages               run `bun run infra` first
 *   bun run capture:languages gin chi       only the languages of these apps
 */
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { traces } from '../../../apps/ingest/src/otlp/signals'
import type { Occurrence } from '../../../packages/core/evaluation/score'
import { assembleTrace, parseStack, routeLabel, type Span } from '../../../packages/core/src'
import { SDK_VERSION } from '../../../packages/semantics/src/sdk'
import { createRandom } from '../samples'
import { APPS, SDKS, WORK } from './apps'
import { SAMPLES } from './samples'

const OUTPUT = join(import.meta.dir, '../../../packages/core/evaluation')
const DATABASE = 'fingerprint_languages'
const SERVER = 'postgres://vittas:vittas@127.0.0.1:5432'
const PORT = 4790
const ROUNDS = 3
const VERSIONS = [
  ['v1', '/srv/app'],
  ['v2', '/home/deploy/releases/current'],
] as const

const spans = new Map<string, Span[]>()

/** The same as our receiver does with a request, without storing anything */
const receiver = Bun.serve({
  port: 0,
  async fetch(request) {
    const format = request.headers.get('content-type')?.includes('json') ? 'json' : 'protobuf'
    if (!new URL(request.url).pathname.endsWith('/traces')) return traces.respond(format, 0)
    const body = new Uint8Array(await request.arrayBuffer())
    const isCompressed = request.headers.get('content-encoding') === 'gzip'
    for (const span of traces.read(isCompressed ? Bun.gunzipSync(body) : body, format).items)
      spans.set(span.traceId, [...(spans.get(span.traceId) ?? []), span])
    return traces.respond(format, 0)
  },
})

/** What the shops depend on. It answers with the status that the path asks for. */
const upstream = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/slow') await Bun.sleep(1500)
    return new Response('{}', { status: Number(pathname.slice(1)) || 200 })
  },
})

/** A line that ends with `v1` or `v2` is only in that version, so lines move and functions change around the errors */
const only = (version: string, code: string) =>
  code.replaceAll(/^(.*?)[ \t]*(?:\/\/|#)(v[12])\n/gm, (_, line, of) => (of === version ? `${line}\n` : ''))

async function install(app: string, version: string, root: string) {
  for (const source of APPS[app]!.sources) await cp(join(import.meta.dir, source), root, { recursive: true })
  for (const path of new Bun.Glob('**/*.*').scanSync({ cwd: root, absolute: true })) {
    const code = await Bun.file(path).text()
    await Bun.write(
      path,
      only(version, code).replaceAll('SDKS/', `${SDKS}/`).replaceAll('SDK_VERSION', SDK_VERSION),
    )
  }
  await APPS[app]!.build(root)
}

const isUp = () =>
  fetch(`http://127.0.0.1:${PORT}/health`).then(
    (response) => response.ok,
    () => false,
  )

async function until(what: string, isTrue: () => boolean | Promise<boolean>) {
  for (let wait = 0; wait < 300; wait++) {
    if (await isTrue()) return
    await Bun.sleep(200)
  }
  throw new Error(`Waited for a minute until ${what}`)
}

/** What the system stores for a request that failed. The stack is the one that decided the place, as the SDK sent it. */
function occurrencesOf(traceId: string) {
  const received = spans.get(traceId) as [Span, ...Span[]]
  const sent = received.flatMap((span) => span.exceptions)
  return assembleTrace(received).exceptions.map(({ type, message, stack, route }) => ({
    route: route ? routeLabel(route) : '',
    type,
    message,
    stacktrace:
      sent.find((raw) => raw.type === type && Bun.deepEquals(parseStack(raw.stacktrace), stack))
        ?.stacktrace ?? '',
  }))
}

/** Triggers every cause in every way, and gives the trace of each request */
async function send(app: string, version: string) {
  await until(`${app} ${version} answers`, isUp)
  const ask = (path: string, method: string, body: unknown, headers?: Record<string, string>) =>
    fetch(`http://127.0.0.1:${PORT}${path}`, {
      method,
      // Some servers close the connection after an error, which a kept one would notice too late
      keepalive: false,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        connection: 'close',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((response) => response.arrayBuffer())
  await ask('/users', 'POST', { email: 'taken@example.com' })

  // The same values every time, but others in each app and version
  const random = createRandom(Bun.hash.crc32(`${app} ${version}`))
  const requests: { defect: string; traceId: string }[] = []
  for (const [defect, calls] of Object.entries(SAMPLES))
    for (const call of APPS[app]!.skipped?.includes(defect) ? [] : calls)
      for (let round = 0; round < ROUNDS; round++) {
        const { method, path, body } = call(random)
        const traceId = random.chars('0123456789abcdef', 32)
        await ask(path, method, body, { traceparent: `00-${traceId}-${'1'.repeat(16)}-01` })
        requests.push({ defect, traceId })
      }
  await until(`${app} ${version} sent every trace`, () =>
    requests.every(({ traceId }) => spans.get(traceId)?.some((span) => span.kind === 'server')),
  )
  return requests
}

async function capture(app: string, version: string, folder: string): Promise<Occurrence[]> {
  const { command, env } = APPS[app]!
  const root = join(WORK, app, version, folder)
  await install(app, version, root)
  const child = Bun.spawn(command, {
    cwd: root,
    env: {
      ...process.env,
      ...env,
      PORT: String(PORT),
      DATABASE,
      DATABASE_URL: `${SERVER}/${DATABASE}`,
      DB_URL: `${SERVER}/${DATABASE}`,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${receiver.port}`,
      OTEL_EXPORTER_OTLP_HEADERS: 'x-vittas-key=test',
      OTEL_SERVICE_NAME: app,
      OTEL_RESOURCE_ATTRIBUTES: `service.version=${version},deployment.environment.name=production`,
      UPSTREAM_URL: `http://127.0.0.1:${upstream.port}`,
      SLOW_URL: `http://127.0.0.1:${upstream.port}/slow`,
      // Nothing listens on port 9, so connecting always fails
      CLOSED_URL: 'http://127.0.0.1:9',
    },
    stdout: 'ignore',
    stderr: Bun.file(join(WORK, `${app}-${version}.log`)),
  })
  const requests = await send(app, version).finally(async () => {
    child.kill()
    await child.exited
  })

  const clean = (text: string) => text.replaceAll(root, folder).replaceAll(SDKS, '/home/ci/sdks')
  return requests.flatMap(({ defect, traceId }) =>
    occurrencesOf(traceId).map(({ route, type, message, stacktrace }) => ({
      app,
      version,
      defect,
      route,
      type,
      message: clean(message),
      stacktrace: clean(stacktrace),
    })),
  )
}

const asked = process.argv.slice(2)
const wanted = new Set(
  Object.entries(APPS)
    .filter(([app]) => asked.length === 0 || asked.includes(app))
    .map(([, { language }]) => language),
)

await rm(WORK, { recursive: true, force: true })
const server = new SQL(`${SERVER}/postgres`)
await server.unsafe(`DROP DATABASE IF EXISTS ${DATABASE}`)
await server.unsafe(`CREATE DATABASE ${DATABASE}`)
try {
  for (const language of wanted) {
    const occurrences: Occurrence[] = []
    for (const [app, { language: own }] of Object.entries(APPS))
      if (own === language)
        for (const [version, folder] of VERSIONS) occurrences.push(...(await capture(app, version, folder)))
    // One line per occurrence, so git shows which ones changed after capturing again
    const lines = occurrences.map((occurrence) => JSON.stringify(occurrence)).join(',\n')
    await Bun.write(join(OUTPUT, `corpus.${language}.json`), `[\n${lines}\n]\n`)
    const defects = new Set(occurrences.map(({ app, defect }) => `${app} ${defect}`))
    console.log(`${language}: ${occurrences.length} occurrences from ${defects.size} causes`)
  }
} finally {
  await server.unsafe(`DROP DATABASE ${DATABASE} WITH (FORCE)`)
  await server.close()
}
await rm(WORK, { recursive: true, force: true })
process.exit(0)
