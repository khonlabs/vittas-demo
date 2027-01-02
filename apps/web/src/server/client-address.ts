import { isIP } from 'node:net'
import { isPublicAddress } from '@vittas/runtime'

/** Tells the app who sent a request. `http-server.ts` replaces it on every request, so nobody can make one up. */
export const CLIENT_ADDRESS_HEADER = 'x-vittas-client-address'

type Connection = {
  /** The other end of the connection. Undefined once it has left. */
  address: string | undefined
  forwardedFor: string | null
  isBehindProxy: boolean
}

/**
 * Who sent a request. A proxy adds who called it at the end of X-Forwarded-For, and anyone can write what comes before that.
 * The proxy is on the same machine or network, so whoever connects straight from the internet is never believed.
 */
export function clientAddressOf({ address, forwardedFor, isBehindProxy }: Connection) {
  if (!isBehindProxy || !address || isPublicAddress(address)) return address
  const caller = forwardedFor?.split(',').at(-1)?.trim() ?? ''
  return isIP(caller) ? caller : address
}
