import { readFileSync } from 'node:fs'
import { API_KEY_HEADER } from '@vittas/semantics'
import type { SignalName } from './connection'
import type { RequestLayer } from './runtime'

/** Every value can come from a standard OpenTelemetry variable instead, so an app with a `.env` needs none of these */
export type VittasOptions = {
  /** Service name, such as `orders`. Defaults to `OTEL_SERVICE_NAME` or the name in `package.json`. */
  service?: string
  /** Address of the receiver, such as `http://localhost:4318`. Defaults to `OTEL_EXPORTER_OTLP_ENDPOINT`. */
  endpoint?: string
  /** The project's key. Defaults to `x-vittas-key` in `OTEL_EXPORTER_OTLP_HEADERS`. */
  apiKey?: string
  /**
   * The running version, used to compare before and after a deploy.
   * Defaults to `OTEL_RESOURCE_ATTRIBUTES`, then the commit that the host deployed, then an ID made from the files of the app.
   * On a developer's machine it is the version in `package.json`.
   */
  version?: string
  /** Such as `production`. Defaults to `OTEL_RESOURCE_ATTRIBUTES` or `NODE_ENV`. */
  environment?: string
  /** Sets the layer of a function by name when the SDK guesses wrong, such as `{ tenant: 'guard' }` */
  layers?: Record<string, RequestLayer>
  /** `false` sends no logs. The same as `OTEL_LOGS_EXPORTER=none`. */
  logs?: boolean
  /** `false` sends no metrics. The same as `OTEL_METRICS_EXPORTER=none`. */
  metrics?: boolean
}

type Environment = Record<string, string | undefined>

const DEFAULT_ENDPOINT = 'http://localhost:4318'

/** The end of an address that someone copied with the path of one kind of data */
const SIGNAL_PATH = /\/(v1\/(traces|logs|metrics)\/?)?$/

/** `localhost:4318` is a valid URL too, with a protocol called `localhost` */
function parseAddress(address: string) {
  const url = URL.parse(address)
  if (url && /^https?:$/.test(url.protocol)) return url
  throw new Error(`The address of Vittas has to start with http:// or https://, but it is "${address}"`)
}

/** The full address for sending one kind of data. Accepts the base address or one that already ends with `/v1/traces`. */
export function endpointOf(signal: SignalName, { endpoint }: VittasOptions, env: Environment = process.env) {
  const own = env[`OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_ENDPOINT`]
  if (!endpoint && own) return parseAddress(own).href
  const url = parseAddress(
    endpoint || env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || DEFAULT_ENDPOINT,
  )
  url.pathname = `${url.pathname.replace(SIGNAL_PATH, '')}/v1/${signal}`
  return url.href
}

/** The key of the project, whether it is set in code or in the headers of OpenTelemetry, as in `a=b,x-vittas-key=vt_1` */
export function apiKeyOf({ apiKey }: VittasOptions, env: Environment = process.env) {
  if (apiKey) return apiKey
  const headers = env.OTEL_EXPORTER_OTLP_HEADERS ?? env.OTEL_EXPORTER_OTLP_TRACES_HEADERS ?? ''
  const pairs = headers.split(',').map((pair) => pair.split('='))
  const [, value = ''] = pairs.find(([name = '']) => name.trim().toLowerCase() === API_KEY_HEADER) ?? []
  return decodeURIComponent(value.trim()) || undefined
}

/** Traces are what Vittas is about, so only the other two can be turned off */
export const isSent = (
  signal: Exclude<SignalName, 'traces'>,
  options: VittasOptions,
  env: Environment = process.env,
) => options[signal] !== false && env[`OTEL_${signal.toUpperCase()}_EXPORTER`] !== 'none'

/** Name and version of the app from the `package.json` in the working folder */
export function packageInfo(): { name?: string; version?: string } {
  try {
    return JSON.parse(readFileSync('package.json', 'utf8'))
  } catch {
    return {}
  }
}
