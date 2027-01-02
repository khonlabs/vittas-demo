import { join } from 'node:path'
import { gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib'
import { type ReportDeployInput, ReportDeployInputSchema } from '@vittas/contracts'
import type { Logger } from '@vittas/runtime'
import { API_KEY_HEADER } from '@vittas/semantics'
import { Elysia, ElysiaError, HTTPError, problem } from 'elysia'
import type { KeyResolver } from './api-keys'
import { MAX_BODY_BYTES, TooLarge } from './limits'
import { MalformedPayload } from './otlp/decode'
import type { OtlpFormat } from './otlp/response'
import { logs, metrics, type Signal, traces } from './otlp/signals'
import type { Pipeline } from './pipeline/pipeline'
import { RecentMap } from './recent-map'

class Unauthorized extends HTTPError.id('unauthorized', 401) {
  readonly detail = `The API key in the ${API_KEY_HEADER} header is wrong or has been revoked`
}
/**
 * OTLP exporters in every language retry on 503. On 500 they drop the batch at once.
 * The one for JavaScript also drops it when it should wait longer than its timeout has left.
 */
const RETRY_LATER = { 'retry-after': '1' }
class Overloaded extends HTTPError.id('overloaded', 503) {
  readonly detail = 'The processing backlog is full. Send again later.'
  readonly headers = RETRY_LATER
}
class KeyCheckUnavailable extends HTTPError.id('key-check-unavailable', 503) {
  readonly detail = 'The API key cannot be checked right now. Send again later.'
  readonly headers = RETRY_LATER
}

/** Recently received batches, enough to cover the time in which SDKs still retry */
const REMEMBERED_PAYLOADS = 10_000

type Dependencies = {
  keys: Pick<KeyResolver, 'resolve'>
  pipeline: Pick<Pipeline, 'accepting' | 'hold' | 'acceptSpans' | 'acceptLogs' | 'acceptMetrics'>
  reportDeploy: (projectId: string, input: ReportDeployInput) => Promise<void>
  /** Folder of the files made by `scripts/pack-sdk`, which are all public */
  sdkDirectory: string
  log: Logger
}

/**
 * Serves the SDK from the same place that receives data, so it installs without an account or a registry.
 * Bun, npm, uv and pip get a file, `go` finds a module proxy at `/sdk/go`, Maven and Gradle a repository at
 * `/sdk/maven`, Composer one at `/sdk/composer`, and NuGet a feed at `/sdk/nuget`.
 * Older versions stay available, because an app installs the exact file it has locked.
 *
 * No part of a path may start with a dot, so nothing outside of the folder can be read.
 */
const SDK_FILE = /^(?:(?!\.)[\w@.-]+\/)*(?!\.)[\w@.-]+$/

/** NuGet only accepts full addresses here, so the feed has the one that it was asked at. */
function nugetFeed(request: Request) {
  const address = new URL('.', request.url)
  // The proxy that adds HTTPS talks to the receiver without it
  if (request.headers.get('x-forwarded-proto') === 'https') address.protocol = 'https:'
  const resources = [
    { '@id': address.href, '@type': 'PackageBaseAddress/3.0.0' },
    { '@id': new URL('registration/', address).href, '@type': 'RegistrationsBaseUrl/3.6.0' },
  ]
  return { version: '3.0.0', resources }
}

const formatOf = (headers: Headers): OtlpFormat =>
  headers.get('content-type')?.includes('json') ? 'json' : 'protobuf'

type Decompress = (body: Uint8Array, limit: { maxOutputLength: number }) => Uint8Array
const DECOMPRESSORS = new Map<string, Decompress>([
  ['gzip', gunzipSync],
  ['deflate', inflateSync],
  ['zstd', zstdDecompressSync],
])

class UnsupportedEncoding extends HTTPError.id('unsupported-encoding', 415) {
  readonly headers = { 'accept-encoding': [...DECOMPRESSORS.keys()].join(', ') }
}

/** Some clients don't say how much they send, so it can be as much as is allowed */
const announcedBytes = (headers: Headers) => Number(headers.get('content-length') ?? MAX_BODY_BYTES)

function decompressed(sent: Uint8Array, headers: Headers) {
  const encoding = headers.get('content-encoding')?.toLowerCase() ?? 'identity'
  if (encoding === 'identity') return sent
  const decompress = DECOMPRESSORS.get(encoding)
  if (!decompress) throw new UnsupportedEncoding(`Cannot read data compressed with ${encoding}`)
  try {
    return new Uint8Array(decompress(sent, { maxOutputLength: MAX_BODY_BYTES }))
  } catch (cause) {
    if (cause instanceof RangeError) throw new TooLarge(`One request can have ${MAX_BODY_BYTES} bytes`)
    throw new MalformedPayload(`Cannot decompress the ${encoding} data`, { cause })
  }
}

export function createApp({ keys, pipeline, reportDeploy, sdkDirectory, log }: Dependencies) {
  const authenticate = async (request: Request) => {
    const owner = await keys.resolve(request.headers.get(API_KEY_HEADER) ?? '').catch((error) => {
      log.error('Could not check the API key', { error })
      throw new KeyCheckUnavailable()
    })
    if (!owner) throw new Unauthorized()
    return owner.projectId
  }

  const refuseWithoutRoom = (projectId: string, bytes: number) => {
    if (!pipeline.accepting(projectId, bytes)) throw new Overloaded()
  }

  /** A request counts as held from the moment that it is on its way. Otherwise many at the same time take any amount of memory. */
  async function upload(projectId: string, request: Request) {
    const bytes = announcedBytes(request.headers)
    refuseWithoutRoom(projectId, bytes)
    pipeline.hold(projectId, bytes)
    try {
      return new Uint8Array(await request.arrayBuffer())
    } finally {
      pipeline.hold(projectId, -bytes)
    }
  }

  /** Only reads what comes with a key and has room, like all other data. Without it, anyone could fill the memory here. */
  async function readDeploy({ request }: { request: Request }): Promise<unknown> {
    const sent = await upload(await authenticate(request), request)
    try {
      return JSON.parse(new TextDecoder().decode(sent))
    } catch (cause) {
      throw new MalformedPayload('Cannot read the deploy, which has to be JSON', { cause })
    }
  }

  /**
   * Handles one kind of data. An SDK that gets no answer sends the same bytes again,
   * and processing them again would count a request, a log or an increase twice.
   */
  function receive<Item>(
    { read, respond }: Signal<Item>,
    accept: (projectId: string, items: Item[]) => void,
  ) {
    /** How many items of each batch were rejected */
    const received = new RecentMap<number>(REMEMBERED_PAYLOADS)
    return async ({ request }: { request: Request }) => {
      const projectId = await authenticate(request)
      const sent = await upload(projectId, request)
      // Again, because a request takes more once it is read, and others that came in the meantime may have filled the memory
      refuseWithoutRoom(projectId, sent.length)
      const format = formatOf(request.headers)
      const body = decompressed(sent, request.headers)
      const payload = `${projectId}:${Bun.hash(body)}`
      const known = received.get(payload)
      if (known !== undefined) return respond(format, known)
      const { items, rejected } = read(body, format)
      accept(projectId, items)
      received.set(payload, rejected)
      return respond(format, rejected)
    }
  }

  /** Also answers HEAD, because Gradle asks that way first. Elysia only does so for a route that says it. */
  const findSdkFile = async (path: string) => {
    const file = SDK_FILE.test(path) ? Bun.file(join(sdkDirectory, path)) : null
    return (await file?.exists()) ? new Response(file) : new Response(null, { status: 404 })
  }

  return new Elysia()
    .onError(Error, ({ error }) => {
      if (error instanceof HTTPError || error instanceof ElysiaError) return
      log.error('Could not receive data', { error })
      return problem(500)
    })
    .get('/health', () => ({ status: 'ok' }))
    .get('/sdk/nuget/index.json', ({ request }) => nugetFeed(request))
    .get('/sdk/*', ({ params }) => findSdkFile(params['*']))
    .head('/sdk/*', ({ params }) => findSdkFile(params['*']))
    .post('/v1/traces', { parse: 'none' }, receive(traces, pipeline.acceptSpans))
    .post('/v1/logs', { parse: 'none' }, receive(logs, pipeline.acceptLogs))
    .post('/v1/metrics', { parse: 'none' }, receive(metrics, pipeline.acceptMetrics))
    .post(
      '/v1/deploys',
      {
        // Elysia would say that the body is broken whatever `parse` throws
        parse: 'none',
        async transform(context) {
          context.body = await readDeploy(context)
        },
        body: ReportDeployInputSchema,
      },
      async ({ request, body, status }) => {
        await reportDeploy(await authenticate(request), body)
        return status(204)
      },
    )
}
