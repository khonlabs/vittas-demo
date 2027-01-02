import { emailServer } from '@vittas/alerts'
import { EmailSetting } from '@vittas/contracts'
import { isOverdue } from '@vittas/core'
import { isPublicAddress, knockAt, NameLookupError } from '@vittas/runtime'
import type { JobContext } from './job'

const SECOND = 1000
/** A lost packet is sent again after 1 and 3 seconds */
const WAIT_MS = 4 * SECOND
/** The addresses of a server fail together, so one look at the other places counts for all of them */
const HOLDS_MS = 5 * SECOND
/** A single answer is enough, so this only has to be more than what is down at the same time */
const MOST_OF_A_KIND = 10

type Place = { url: string; mayReachPrivate: boolean }
/** `addresses` is empty when no name server could say where the host leads */
type Knock = { host: string; addresses: string[]; answers: boolean }

/** Most names lead to the internet, so that is what a name that can't be looked up counts as */
const isPrivate = ({ addresses }: Knock) => !addresses.every(isPublicAddress)

/** What runs next to Vittas can be reached without a network. Only this name leads from a container to its own machine. */
const isThisMachine = ({ host, addresses }: Knock) =>
  host === 'host.docker.internal' ||
  addresses.some((address) => address === '::1' || address.startsWith('127.'))

/** A server that is down takes everything on it along, so its other names and ports say nothing about the way there */
const isSameServer = (a: Knock, b: Knock) =>
  a.host === b.host || a.addresses.some((address) => b.addresses.includes(address))

/** One URL for each host */
const hostsOf = (urls: string[]) =>
  [...new Map(urls.map((url) => [new URL(url).hostname, url])).values()].slice(0, MOST_OF_A_KIND)

/**
 * Where the messages of an organization go, and its addresses that answered lately. So Vittas calls no service that
 * nobody here chose, and no organization can change what counts for another one.
 */
async function knownPlaces(
  { postgres, settings }: JobContext,
  organizationId: string,
  mayReachPrivate: boolean,
): Promise<Place[]> {
  const [email, webhooks, checks] = await Promise.all([
    settings.read(EmailSetting),
    postgres.query.destination.findMany({
      where: { organizationId, kind: 'webhook' },
      with: {
        deliveries: { where: { status: { ne: 'pending' } }, orderBy: { id: 'desc' }, limit: 1 },
      },
    }),
    postgres.query.uptimeCheck.findMany({
      where: { project: { organizationId } },
      with: { results: { orderBy: { checkedAt: 'desc' }, limit: 1 } },
    }),
  ])
  // One that is gone for good would look like a Vittas that is always offline, and no outage would ever count
  const working = webhooks.filter(({ deliveries: [latest] }) => latest?.status !== 'failed')
  const now = Date.now()
  const answered = checks.filter(
    ({ intervalMinutes, results: [latest] }) =>
      // An HTTP error is an answer too, because this is about the way there
      latest?.statusCode && !isOverdue(latest.checkedAt.getTime(), intervalMinutes, now),
  )
  return [
    // Only the person who installed Vittas chooses this one
    ...(email ? [{ url: emailServer(email), mayReachPrivate: true }] : []),
    ...[working.map(({ target }) => target!), answered.map(({ url }) => url)]
      .flatMap(hostsOf)
      .map((url) => ({ url, mayReachPrivate })),
  ]
}

/**
 * Tells an address that is down from a Vittas that is offline, when no answer came at all.
 *
 * Vittas is online when the address itself or another known server in the same network takes a connection. The internet
 * says nothing about the private network, and the other way round. Without anything to compare with, the address counts
 * as down, because a false alarm is better than an outage that nobody hears about.
 */
export function createOnlineCheck(context: JobContext) {
  const recent = new Map<string, Promise<Knock[]>>()

  /** Null when the place can't tell: its name leads nowhere, or to where its organization must not go */
  async function knock({ url, mayReachPrivate }: Place): Promise<Knock | null> {
    const host = new URL(url).hostname
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(WAIT_MS)])
    try {
      return { host, ...(await knockAt(url, { mayReachPrivate, signal })) }
    } catch (error) {
      const isSilent = signal.aborted || error instanceof NameLookupError
      return isSilent ? { host, addresses: [], answers: false } : null
    }
  }

  function knockAtOthers(organizationId: string, mayReachPrivate: boolean) {
    const known = recent.get(organizationId)
    if (known) return known
    const knocks = knownPlaces(context, organizationId, mayReachPrivate)
      .then((places) => Promise.all(places.map(knock)))
      .then((results) => results.filter((result) => result !== null))
    recent.set(organizationId, knocks)
    setTimeout(() => recent.delete(organizationId), HOLDS_MS).unref()
    return knocks
  }

  return async function isOnlineFor(
    { url, project }: { url: string; project: { organizationId: string } },
    mayReachPrivate: boolean,
  ) {
    const own = await knock({ url, mayReachPrivate })
    if (!own || own.answers) return true
    const others = (await knockAtOthers(project.organizationId, mayReachPrivate)).filter(
      (other) => isPrivate(other) === isPrivate(own) && !isThisMachine(other) && !isSameServer(other, own),
    )
    return others.length === 0 || others.some(({ answers }) => answers)
  }
}
