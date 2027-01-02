import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import dgram from 'node:dgram'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import { lookUp } from './name-lookup'

const A = 1
const CNAME = 5
const AAAA = 28

const nameIn = (name: string) =>
  Buffer.concat([
    ...name.split('.').map((label) => Buffer.from([label.length, ...Buffer.from(label)])),
    Buffer.of(0),
  ])

type DnsRecord = { name?: string; type: number; data: Buffer }
const v4 = (ip: string, name?: string): DnsRecord => ({
  name,
  type: A,
  data: Buffer.from(ip.split('.').map(Number)),
})
const v6 = (hex: string): DnsRecord => ({ type: AAAA, data: Buffer.from(hex, 'hex') })
const alias = (to: string, name?: string): DnsRecord => ({ name, type: CNAME, data: nameIn(to) })

const NO_SUCH_NAME = 3
const SERVER_FAILS = 2
/** What the name server of these tests knows, as records or as the code of an error. It never answers a name that isn't here. */
const ZONE: Record<string, DnsRecord[] | number> = {
  'shop.example.com': [v4('192.0.2.1'), v4('192.0.2.2'), v6('20010db8000000000000000000000001')],
  'many.example.com': Array.from({ length: 200 }, (_, n) => v4(`192.0.2.${n}`)),
  'www.example.com': [alias('edge.cdn.test'), v4('192.0.2.9', 'edge.cdn.test')],
  'api.corp.test': [v4('10.0.0.7')],
  api: NO_SUCH_NAME,
  'a.b.corp.test': [v4('10.0.0.8')],
  'a.b': [v4('192.0.2.3')],
  'empty.example.com': [],
  'broken.example.com': SERVER_FAILS,
}

/** The most that fits in one packet. The rest needs a connection. */
const MAX_PACKET = 512
const TRUNCATED = 0x200

const asked: string[] = []
/** The answer to a question, and undefined when it gets none */
function answerTo(query: Buffer, maxBytes = Number.POSITIVE_INFINITY) {
  const labels: string[] = []
  let at = 12
  for (; query[at]; at += query[at]! + 1) labels.push(query.toString('latin1', at + 1, at + 1 + query[at]!))
  const name = labels.join('.').toLowerCase()
  const asksFor = query.readUInt16BE(at + 1)
  if (asksFor === A) asked.push(name)
  const known = ZONE[name]
  if (known === undefined) return undefined
  const found =
    typeof known === 'number' ? [] : known.filter(({ type }) => type === asksFor || type === CNAME)
  const write = (records: DnsRecord[], flags: number) => {
    const header = Buffer.alloc(12)
    query.copy(header, 0, 0, 2)
    header.writeUInt16BE(0x8180 | flags, 2)
    header.writeUInt16BE(1, 4)
    header.writeUInt16BE(records.length, 6)
    const written = records.map((record) => {
      const rest = Buffer.alloc(10)
      rest.writeUInt16BE(record.type, 0)
      rest.writeUInt16BE(1, 2)
      rest.writeUInt16BE(record.data.length, 8)
      return Buffer.concat([nameIn(record.name ?? name), rest, record.data])
    })
    return Buffer.concat([header, query.subarray(12, at + 5), ...written])
  }
  const answer = write(found, typeof known === 'number' ? known : 0)
  return answer.length > maxBytes ? write(found.slice(0, 1), TRUNCATED) : answer
}

/** Takes every question, and sends what fits in one packet */
function answerPackets() {
  const packets = dgram.createSocket('udp4')
  packets.on('message', (query, { port, address }) => {
    const answer = answerTo(query, MAX_PACKET)
    if (answer) packets.send(answer, port, address)
  })
  return packets
}
/** Takes the questions whose answer doesn't fit in a packet. Both start with their length. */
const connections = net.createServer((socket) =>
  socket.on('data', (data: Buffer) => {
    const answer = answerTo(data.subarray(2))!
    const length = Buffer.alloc(2)
    length.writeUInt16BE(answer.length)
    socket.write(Buffer.concat([length, answer]))
  }),
)

/** A name server has the same port for both. A free one for connections can be taken for packets, and then another one is tried. */
async function listen() {
  while (true) {
    await once(connections.listen(0, '127.0.0.1'), 'listening')
    const { port } = connections.address() as net.AddressInfo
    const packets = answerPackets()
    try {
      await once(packets.bind(port, '127.0.0.1'), 'listening')
      return { port, packets }
    } catch {
      await once(connections.close(), 'close')
    }
  }
}
const { port, packets } = await listen()
afterAll(() => {
  packets.close()
  connections.close()
})

const { Resolver } = dns
const files: Record<string, string> = {}
const mocks: { mockRestore(): void }[] = []
beforeEach(() => {
  asked.length = 0
  files['/etc/hosts'] = '127.0.0.1\tlocalhost\n::1 localhost ip6-localhost # this machine\n'
  files['/etc/resolv.conf'] = 'nameserver 127.0.0.1\n'
  mocks.push(
    spyOn(fs, 'readFileSync').mockImplementation(((path: string) => files[path]) as never),
    // The real one, only with the server above
    spyOn(dns, 'Resolver').mockImplementation(((options: { timeout: number; tries: number }) => {
      const resolver = new Resolver(options)
      resolver.setServers([`127.0.0.1:${port}`])
      return resolver
    }) as never),
  )
})
afterEach(() => {
  for (const mock of mocks.splice(0)) mock.mockRestore()
})

test('a name leads to all of its addresses, IPv4 first', async () => {
  expect(await lookUp('shop.example.com')).toEqual(['192.0.2.1', '192.0.2.2', '2001:db8::1'])
})

test('a name leads to all of its addresses through other names, and when they need more than one packet', async () => {
  expect(await lookUp('www.example.com')).toEqual(['192.0.2.9'])
  expect(await lookUp('many.example.com')).toHaveLength(200)
})

test('names that only this machine knows come from its own list, and no name server hears of them', async () => {
  files['/etc/hosts'] += '172.17.0.1 host.docker.internal\n'
  expect(await lookUp('localhost')).toEqual(['127.0.0.1', '::1'])
  expect(await lookUp('Host.Docker.Internal')).toEqual(['172.17.0.1'])
  expect(asked).toEqual([])
})

test('a short name is looked for in the domains of the network first', async () => {
  files['/etc/resolv.conf'] = 'nameserver 127.0.0.1\nsearch . corp.test\n'
  expect(await lookUp('api')).toEqual(['10.0.0.7'])
  // Has enough dots to be complete
  expect(await lookUp('a.b')).toEqual(['192.0.2.3'])
  files['/etc/resolv.conf'] += 'options timeout:2 ndots:2\n'
  expect(await lookUp('a.b')).toEqual(['10.0.0.8'])
  expect(await lookUp('a.b.')).toEqual(['192.0.2.3'])
})

test('a name without an address is another problem than a name server that fails', async () => {
  for (const name of ['api', 'empty.example.com'])
    await expect(lookUp(name)).rejects.toMatchObject({ code: 'ENOTFOUND' })
  await expect(lookUp('broken.example.com')).rejects.toMatchObject({ code: 'NAME_LOOKUP_FAILED' })
})

test('a silent name server holds up no other name, no other work of the process and no one who stopped waiting', async () => {
  const waiting = new AbortController()
  const silent = Array.from({ length: 50 }, (_, n) => lookUp(`silent-${n}.example.com`, waiting.signal))
  const ended = Promise.allSettled(silent)
  const startedAt = performance.now()
  await lookUp('shop.example.com')
  // Uses the threads that every other connection of the process needs too
  await dns.lookup('localhost')
  await expect(lookUp('silent.example.com', AbortSignal.timeout(100))).rejects.toMatchObject({
    name: 'TimeoutError',
  })
  waiting.abort()
  expect((await ended).every(({ status }) => status === 'rejected')).toBe(true)
  expect(performance.now() - startedAt).toBeLessThan(1_000)
})
