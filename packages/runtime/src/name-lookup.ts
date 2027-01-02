import dns from 'node:dns/promises'
import fs from 'node:fs'

/** A server that lost the question gets one more, and both tries end within 6 seconds */
const PATIENCE = { timeout: 2_000, tries: 2 }

/** The name servers say that the name has no address */
export class UnknownNameError extends Error {
  override name = 'UnknownNameError'
  readonly code = 'ENOTFOUND'
}

/** No name server could say where the name leads. `cause` is what went wrong there, and not at the address. */
export class NameLookupError extends Error {
  override name = 'NameLookupError'
  readonly code = 'NAME_LOOKUP_FAILED'
}

/** Read each time, because Docker and DHCP change these files. They are small, and not every system has them. */
function linesOf(path: string) {
  try {
    return fs
      .readFileSync(path, 'utf8')
      .split('\n')
      .map((line) =>
        line
          .replace(/[#;].*/, '')
          .trim()
          .split(/\s+/),
      )
  } catch {
    return []
  }
}

/** Names that only this machine knows, such as `localhost` and `host.docker.internal` */
const fromHostsFile = (host: string) =>
  linesOf('/etc/hosts').flatMap(([address, ...names]) =>
    names.some((name) => name.toLowerCase() === host) ? address! : [],
  )

/** What to ask for, in this order. A short name such as `shop` can be one of the network that this machine is in. */
function candidatesFor(host: string) {
  const config = linesOf('/etc/resolv.conf')
  const domains = config.findLast(([key]) => key === 'search' || key === 'domain')?.slice(1) ?? []
  const options = config.flatMap(([key, ...values]) => (key === 'options' ? values : []))
  const ndots = Number(options.findLast((option) => option.startsWith('ndots:'))?.slice(6) ?? 1)
  const isComplete = host.endsWith('.') || host.split('.').length - 1 >= ndots
  // Some systems write a single dot when there is no domain to search
  const searched = isComplete ? [] : domains.filter((domain) => domain !== '.')
  return [...searched.map((domain) => `${host}.${domain}`), host]
}

/** What a name server says about a name without an address of this kind */
const NO_ADDRESS = new Set(['ENOTFOUND', 'ENODATA'])

/** IPv4 first, because many servers have no way out over IPv6. A problem with one kind doesn't hide the other. */
async function ask(resolver: dns.Resolver, name: string) {
  const answers = await Promise.allSettled([resolver.resolve4(name), resolver.resolve6(name)])
  const found = answers.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []))
  const problems = answers.flatMap((answer) =>
    answer.status === 'rejected' && !NO_ADDRESS.has(answer.reason.code) ? answer.reason : [],
  )
  if (found.length === 0 && problems.length > 0)
    throw new NameLookupError(`No name server could look up ${name}`, { cause: problems[0] })
  return found
}

/**
 * Every address of a name, the way the C library of our image (musl) finds them, but without its threads. The whole process
 * shares only a few of those, and a name whose server is silent keeps one busy for many seconds. Ends as soon as the signal does.
 */
export async function lookUp(name: string, signal?: AbortSignal | null) {
  signal?.throwIfAborted()
  const host = name.toLowerCase()
  const local = fromHostsFile(host)
  if (local.length > 0) return local
  // A new one each time. It remembers answers for as long as they say, and a container that starts again gets another address.
  const resolver = new dns.Resolver(PATIENCE)
  const stop = () => resolver.cancel()
  signal?.addEventListener('abort', stop)
  try {
    for (const candidate of candidatesFor(host)) {
      const found = await ask(resolver, candidate)
      if (found.length > 0) return found
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
  }
  throw new UnknownNameError(`${host} leads to no address`)
}
