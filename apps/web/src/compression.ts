import { Duplex } from 'node:stream'
import { promisify } from 'node:util'
import { constants, createGzip, gzip } from 'node:zlib'

/** Smaller answers fit into one packet either way */
const MIN_BYTES = 1024

/**
 * Pages hold secrets such as invite links next to text from their address. Someone who watches the traffic and opens
 * pages from another site could guess a secret from how well it compresses (BREACH). So only requests of Vittas itself count.
 */
const FROM_HERE = new Set([null, 'none', 'same-origin'])

/** Makes pages and JSON smaller and says so in `headers`. The rest stays as it is, such as files that are encrypted already. */
export async function compress(request: Request, body: Response['body'], headers: Headers) {
  const type = headers.get('content-type') ?? ''
  const accepts = request.headers.get('accept-encoding')?.includes('gzip')
  if (!body || !accepts || !FROM_HERE.has(request.headers.get('sec-fetch-site'))) return body

  if (type.startsWith('text/html')) {
    headers.set('content-encoding', 'gzip')
    headers.delete('content-length')
    // The server sends a page in parts. The flush lets each one go on its way at once.
    const flushed: unknown = Duplex.toWeb(createGzip({ flush: constants.Z_SYNC_FLUSH }))
    // Node.js and browsers have their own types for the same streams
    return body.pipeThrough(flushed as ReadableWritablePair<Uint8Array>)
  }
  if (type.startsWith('application/json')) {
    const json = await new Response(body).bytes()
    if (json.length < MIN_BYTES) return json
    headers.set('content-encoding', 'gzip')
    headers.delete('content-length')
    return promisify(gzip)(json)
  }
  return body
}
