import dns from 'node:dns/promises'
import ipaddr from 'ipaddr.js'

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

/** Whether an IP address is on the internet, and not on this machine or in a private network */
export const isPublicAddress = (address: string) => ipaddr.process(address).range() === 'unicast'

/** Where a host leads right now. One private address among them is enough to refuse it, because the next request could go there. */
async function publicAddressOf(host: string) {
  const found = ipaddr.isValid(host)
    ? [host]
    : // IPv4 first, because many servers have no way out over IPv6
      (await dns.lookup(host, { all: true, order: 'ipv4first' })).map(({ address }) => address)
  if (!found.every(isPublicAddress)) throw new PrivateAddressError()
  return found[0]!
}

/** Goes to the address that was checked. Looking the name up again could give another one. */
async function request(url: URL, init: RequestInit | undefined) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const address = await publicAddressOf(host)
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

/** The same limit as Bun */
const MAX_REDIRECTS = 20

/** Follows redirects itself, because each one can lead into the private network. Only a GET is safe to send again. */
async function fetchPublic(input: string | URL, init?: RequestInit) {
  let url = new URL(input)
  const follows = init?.redirect !== 'manual' && (init?.method ?? 'GET') === 'GET'
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await request(url, init)
    const next = response.headers.get('location')
    if (!follows || next === null || response.status < 300 || response.status >= 400) return response
    await response.body?.cancel()
    url = new URL(next, url)
  }
  throw Object.assign(new Error('Too many redirects'), { code: 'TooManyRedirects' })
}

/**
 * For requests to addresses that users enter. Anyone can sign up, so most organizations only get out to the internet,
 * and never to the databases or the other machines next to Vittas.
 */
export const outbound = (mayReachPrivate: boolean) =>
  mayReachPrivate ? fetch : (fetchPublic as typeof fetch)
