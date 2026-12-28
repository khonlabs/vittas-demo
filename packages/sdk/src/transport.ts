import { readFileSync } from 'node:fs'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { parseKeyPairsIntoRecord } from '@opentelemetry/core'
import { API_KEY_HEADER, SDK_VERSION } from '@vittas/semantics'
import type { SignalName } from './connection'

/** Vittas that says nothing for this long, also while connecting, does not answer */
const SILENCE_MS = 5_000

type Environment = Record<string, string | undefined>

/** Where one kind of data goes. It can be handed to another thread, which sends in the same way. */
export type Target = {
  url: string
  headers: Record<string, string>
  /** Settings of the agent of `node:http`: certificates, and the proxy where Node.js knows how to use one */
  agent: { ca?: Uint8Array; cert?: Uint8Array; key?: Uint8Array; proxyEnv?: Environment }
}

export type Delivery = Target & { body: Uint8Array }

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']

/** The variables of OpenTelemetry can name certificates and further headers, for everything or for one kind of data */
export function targetOf(
  signal: SignalName,
  url: string,
  apiKey: string,
  env: Environment = process.env,
): Target {
  const own = `OTEL_EXPORTER_OTLP_${signal.toUpperCase()}`
  const fileIn = (name: string) => {
    const path = env[`${own}_${name}`] || env[`OTEL_EXPORTER_OTLP_${name}`]
    return path ? readFileSync(path) : undefined
  }
  return {
    url,
    headers: {
      ...parseKeyPairsIntoRecord(env.OTEL_EXPORTER_OTLP_HEADERS),
      ...parseKeyPairsIntoRecord(env[`${own}_HEADERS`]),
      [API_KEY_HEADER]: apiKey,
      'content-type': 'application/json',
      'user-agent': `vittas-sdk/${SDK_VERSION}`,
    },
    agent: {
      ca: fileIn('CERTIFICATE'),
      cert: fileIn('CLIENT_CERTIFICATE'),
      key: fileIn('CLIENT_KEY'),
      proxyEnv: Object.fromEntries(PROXY_VARIABLES.map((name) => [name, env[name]])),
    },
  }
}

/** The server can close a connection in the moment that it is used again. That says nothing about whether it is there. */
const wasClosed = (error: NodeJS.ErrnoException, { reusedSocket }: http.ClientRequest) =>
  reusedSocket && error.code === 'ECONNRESET'

export function createTransport({ url, agent: settings }: Target) {
  const client = url.startsWith('https:') ? https : http
  const agent = new client.Agent({ keepAlive: true, ...settings } as https.AgentOptions)
  return function send(delivery: Delivery): Promise<IncomingMessage> {
    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>()
    const { headers, body } = delivery
    const request = client.request(url, { method: 'POST', headers, agent, timeout: SILENCE_MS })
    request
      .on('response', (answer) => {
        // The status says everything. The rest has to be read before the connection can be used again.
        answer.on('error', () => {}).resume()
        resolve(answer)
      })
      .on('error', (error) => (wasClosed(error, request) ? resolve(send(delivery)) : reject(error)))
      .on('timeout', () => request.destroy())
      // The app decides when it is done. Only `flush` makes it wait, and not for long.
      .on('socket', (socket) => socket.unref())
      .end(body)
    return promise
  }
}
