import { isLoopback } from '@vittas/core/link'

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS'])

export const isWrite = ({ method }: Request) => !READ_ONLY.has(method)

/**
 * Addresses that can open this web app. Without PUBLIC_URL it works from any address that reaches this machine,
 * such as localhost or a local IP. Requests from another site have an Origin that differs from Host, so they are still told apart.
 */
export function trustedOrigins(headers: Headers, publicUrl?: string) {
  const host = headers.get('host')
  return [
    ...(host ? [`http://${host}`, `https://${host}`] : []),
    ...(publicUrl ? [new URL(publicUrl).origin] : []),
  ]
}

/** SameSite=Lax cookies are still sent from another app on a different localhost port, so check Origin before changing data. */
export function isForeignWrite(request: Request, publicUrl?: string) {
  const origin = request.headers.get('origin')
  return !!origin && isWrite(request) && !trustedOrigins(request.headers, publicUrl).includes(origin)
}

/**
 * With https in PUBLIC_URL, browsers only keep the session cookie of a page that was opened over HTTPS, or on this machine.
 * From any other address, signing in would seem to do nothing.
 */
export function isWithoutHttps(request: Request, publicUrl: string) {
  const origin = request.headers.get('origin')
  if (!origin || !isWrite(request) || !publicUrl.startsWith('https://')) return false
  const { protocol, hostname } = new URL(origin)
  return protocol === 'http:' && !isLoopback(hostname)
}
