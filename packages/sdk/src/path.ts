/** Parts of a path that are ids, keys or email addresses, such as in `/bot<token>/sendMessage` */
const VARIABLE_SEGMENT = /^\d+$|^(?=.*\d).{8,}$|^.{32,}$|@|%40/

/** A path often has a person or a key in it, so only its shape is sent, such as `/orders/:id` */
export const shapeOf = (path: string) =>
  path
    .split('/')
    .map((segment) => (VARIABLE_SEGMENT.test(segment) ? ':id' : segment))
    .join('/')

/** The address of another service, without the parts that may be about a person. Undefined when it cannot be read, as some addresses for a proxy. */
export function describeUrl(full: string) {
  const url = URL.parse(full)
  if (!url) return undefined
  const { protocol, host, hostname, port, pathname } = url
  const path = shapeOf(pathname)
  return {
    url: `${protocol}//${host}${path}`,
    target: host + path,
    host: hostname,
    port: Number(port) || (protocol === 'https:' ? 443 : 80),
  }
}
