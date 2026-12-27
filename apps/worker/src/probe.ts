import { setTimeout as sleep } from 'node:timers/promises'
import type { UptimeResult } from '@vittas/contracts'

const SECOND = 1000
type ProbeOptions = {
  signal: AbortSignal
  /** Decides which addresses can be reached, see `outbound` */
  fetch: typeof fetch
  timeoutMs?: number
  retryAfterMs?: number
}

/** Problems of the connection that people can fix once they know which one it is */
const REASONS: Record<string, string> = {
  PRIVATE_ADDRESS: 'The address is inside the private network of Vittas',
  ECONNREFUSED: 'The server refused the connection',
  ENOTFOUND: "The domain name doesn't lead to a server",
  TooManyRedirects: 'Too many redirects',
  CERT_HAS_EXPIRED: 'The certificate has expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'The certificate is not trusted',
  SELF_SIGNED_CERT_IN_CHAIN: 'The certificate is not trusted',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'The certificate is not trusted',
  ERR_TLS_CERT_ALTNAME_INVALID: 'The certificate is for another domain',
}

const reasonOf = ({ name, code }: Error & { code?: unknown }, timeoutMs: number) =>
  name === 'TimeoutError'
    ? `No answer within ${timeoutMs / SECOND} seconds`
    : (REASONS[String(code)] ?? 'The connection failed')

/** One request, as someone would make who opens the address for the first time */
async function request(
  url: string,
  { signal, fetch, timeoutMs }: Required<Omit<ProbeOptions, 'retryAfterMs'>>,
): Promise<UptimeResult> {
  const checkedAt = Date.now()
  const startedAt = performance.now()
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': 'Vittas uptime check' },
      // A connection left from the last check would hide problems with the domain name or the certificate
      keepalive: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    })
    const durationMs = performance.now() - startedAt
    await response.body?.cancel()
    return { checkedAt, up: response.ok, statusCode: response.status, durationMs, error: null }
  } catch (error) {
    signal.throwIfAborted()
    return {
      checkedAt,
      up: false,
      statusCode: null,
      durationMs: null,
      error: reasonOf(error as Error, timeoutMs),
    }
  }
}

/**
 * Whether an address answers with a success after following redirects.
 * A failure is tried once more, because one lost packet doesn't mean that the address is down.
 */
export async function probe(
  url: string,
  { signal, fetch, timeoutMs = 10 * SECOND, retryAfterMs = 3 * SECOND }: ProbeOptions,
): Promise<UptimeResult> {
  const options = { signal, fetch, timeoutMs }
  const first = await request(url, options)
  if (first.up) return first
  await sleep(retryAfterMs, null, { signal })
  return request(url, options)
}
