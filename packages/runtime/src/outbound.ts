import { once } from 'node:events'
import net from 'node:net'
import ipaddr from 'ipaddr.js'
import { lookUp } from './name-lookup'

/** Users see `message` as is. `code` is where Bun has the reason when a request fails. */
export class PrivateAddressError extends Error {
  override name = 'PrivateAddressError'
  readonly code = 'PRIVATE_ADDRESS'
  constructor() {
    super(
      'This address is inside the private network of the server that runs Vittas. Only organizations owned by the person who installed Vittas can use it.',
    )
  }
}

/** The only part of IPv6 that is in use on the internet. Outside of it are old ways to write an IPv4 address, such as `::127.0.0.1`. */
const INTERNET_V6 = ipaddr.IPv6.parseCIDR('2000::/3')

/** Whether an IP address is on the internet, and not on this machine, in the office or in the network of the containers */
export function isPublicAddress(address: string) {
  const ip = ipaddr.process(address)
  return ip.range() === 'unicast' && (ip instanceof ipaddr.IPv4 || ip.match(INTERNET_V6))
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')

/** Where a URL leads right now. One private address among them is enough to refuse it, because the next request could go there. */
async function addressesOf(url: URL, mayReachPrivate: boolean, signal?: AbortSignal | null) {
  const host = hostOf(url)
  const found = ipaddr.isValid(host) ? [host] : await lookUp(host, signal)
  if (!mayReachPrivate && !found.every(isPublicAddress)) throw new PrivateAddressError()
  return found
}

/** One request to an address that was checked. Looking the name up again could give another one. */
function fetchFrom(address: string, url: URL, init: RequestInit | undefined) {
  const host = hostOf(url)
  if (address === host) return fetch(url, { ...init, redirect: 'manual' })
  const pinned = new URL(url)
  pinned.hostname = address.includes(':') ? `[${address}]` : address
  const headers = new Headers(init?.headers)
  headers.set('host', url.host)
  return fetch(pinned, {
    ...init,
    headers,
    redirect: 'manual',
    // A connection that stays open belongs to an address and not to a name
    keepalive: false,
    // The certificate still has to be the one of the name
    tls: { serverName: host },
  })
}

/** Nothing was sent when a request ends like this, so the next address of the name can have it */
const NEVER_CONNECTED = new Set([
  'ECONNREFUSED',
  // This machine has no way out over that kind of address
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
  'EAFNOSUPPORT',
])

async function request(url: URL, init: RequestInit | undefined, mayReachPrivate: boolean) {
  // Everything else, such as `file:`, doesn't leave this machine
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`${url.protocol} is not an address on the web`)
  const problems: unknown[] = []
  for (const address of await addressesOf(url, mayReachPrivate, init?.signal)) {
    try {
      return await fetchFrom(address, url, init)
    } catch (error) {
      if (!NEVER_CONNECTED.has((error as NodeJS.ErrnoException).code ?? '')) throw error
      problems.push(error)
    }
  }
  throw problems[0]
}

/** The same limit as Bun */
const MAX_REDIRECTS = 20

/**
 * For every request to an address that users enter. Anyone can sign up, so most organizations only get out to the internet,
 * and never to the databases or the other machines next to Vittas.
 *
 * It follows redirects itself, because each one can lead into the private network. Only a GET is safe to send again.
 */
export const outbound = (mayReachPrivate: boolean) =>
  (async (input: string | URL, init?: RequestInit) => {
    let url = new URL(input)
    const follows = init?.redirect !== 'manual' && (init?.method ?? 'GET') === 'GET'
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const response = await request(url, init, mayReachPrivate)
      const next = response.headers.get('location')
      if (!follows || next === null || response.status < 300 || response.status >= 400) return response
      await response.body?.cancel()
      url = new URL(next, url)
    }
    throw Object.assign(new Error('Too many redirects'), { code: 'TooManyRedirects' })
  }) as typeof fetch

const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 }

async function takesConnection(host: string, port: number, signal: AbortSignal) {
  const socket = net.connect({ host, port })
  try {
    await once(socket, 'connect', { signal })
    return true
  } catch (error) {
    // Only a machine that is there can refuse
    return (error as NodeJS.ErrnoException).code === 'ECONNREFUSED'
  } finally {
    socket.destroy()
  }
}

/** Where a URL leads, and whether a machine is there. It only opens a connection and sends nothing. */
export async function knockAt(
  input: string,
  { mayReachPrivate, signal }: { mayReachPrivate: boolean; signal: AbortSignal },
) {
  const url = new URL(input)
  const port = Number(url.port) || DEFAULT_PORTS[url.protocol]!
  const addresses = await addressesOf(url, mayReachPrivate, signal)
  for (const address of addresses)
    if (await takesConnection(address, port, signal)) return { addresses, answers: true }
  return { addresses, answers: false }
}
