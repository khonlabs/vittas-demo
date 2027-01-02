import { afterAll, afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import dns from 'node:dns/promises'
import { knockAt, outbound } from './outbound'

/** Something next to Vittas that only the operator may reach, such as its database */
const inside = Bun.serve({ port: 0, fetch: () => new Response('secret') })
afterAll(() => inside.stop(true))

const PUBLIC = '93.184.216.34'
/** What the name servers say. Without an entry, the name is unknown. */
let leadsTo: Record<string, string[]>
let fetching: Mock<typeof fetch>
const mocks: { mockRestore(): void }[] = []
const answer = (isKind: (address: string) => boolean) =>
  (async (name: string) => leadsTo[name]?.filter(isKind) ?? []) as never
beforeEach(() => {
  leadsTo = { 'example.com': [PUBLIC], 'hooks.example.com': [PUBLIC] }
  fetching = spyOn(globalThis, 'fetch')
  mocks.push(
    fetching,
    spyOn(dns.Resolver.prototype, 'resolve4').mockImplementation(answer((address) => !address.includes(':'))),
    spyOn(dns.Resolver.prototype, 'resolve6').mockImplementation(answer((address) => address.includes(':'))),
  )
})
afterEach(() => {
  for (const mock of mocks.splice(0)) mock.mockRestore()
})

const get = outbound(false)

test('an organization of the operator reaches what is next to Vittas, by address and by name', async () => {
  leadsTo.shop = ['127.0.0.1']
  for (const host of ['127.0.0.1', 'localhost', 'shop'])
    expect(await (await outbound(true)(`http://${host}:${inside.port}`)).text()).toBe('secret')
})

test('the next address of a name is used when nothing listens at the first one', async () => {
  leadsTo['two.example.com'] = ['127.0.0.2', '127.0.0.1']
  const second = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('here') })
  expect(await (await outbound(true)(`http://two.example.com:${second.port}`)).text()).toBe('here')
  await second.stop(true)
  await expect(outbound(true)(`http://two.example.com:${second.port}`)).rejects.toMatchObject({
    code: 'ECONNREFUSED',
  })
})

test('a request ends with its signal, also while the name server is silent', async () => {
  const silent = Promise.withResolvers<never>()
  mocks.push(
    spyOn(dns.Resolver.prototype, 'resolve4').mockImplementation((() => silent.promise) as never),
    spyOn(dns.Resolver.prototype, 'cancel').mockImplementation(() => silent.reject(new Error('cancelled'))),
  )
  await expect(get('https://example.com', { signal: AbortSignal.timeout(20) })).rejects.toMatchObject({
    name: 'TimeoutError',
  })
})

test('only addresses on the web can be reached, also through a redirect', async () => {
  await expect(outbound(true)('file:///etc/hostname')).rejects.toThrow('not an address on the web')
  fetching.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: 'file:///etc/hostname' } }),
  )
  await expect(outbound(true)('https://example.com')).rejects.toThrow('not an address on the web')
})

test.each([
  ['its name', () => `http://localhost:${inside.port}`],
  ['its address', () => `http://127.0.0.1:${inside.port}`],
  ['another way to write its address', () => `http://2130706433:${inside.port}`],
  ['its IPv6 address', () => `http://[::1]:${inside.port}`],
  ['an IPv4 address inside of an IPv6 address', () => `http://[::ffff:127.0.0.1]:${inside.port}`],
  ['the old way to write one inside of the other', () => `http://[::127.0.0.1]:${inside.port}`],
  ['a machine in the same network', () => 'http://10.0.0.5'],
  ['the metadata of a cloud server', () => 'http://169.254.169.254/latest/meta-data'],
])('nobody else gets in through %s', async (_, url) => {
  await expect(get(url())).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' })
  expect(fetching).not.toHaveBeenCalled()
})

test.each(['192.168.1.10', 'fd00::1'])('a name that leads to %s among others is refused', async (address) => {
  leadsTo['hooks.example.com'] = [PUBLIC, address]
  await expect(get('https://hooks.example.com')).rejects.toThrow('private network')
  expect(fetching).not.toHaveBeenCalled()
})

test('a request goes to the address that was checked, and still names the host that the user entered', async () => {
  fetching.mockResolvedValue(new Response('ok'))
  const response = await get('https://hooks.example.com:8443/path?a=1', {
    method: 'POST',
    headers: { 'x-key': '1' },
    body: '{}',
  })
  expect(await response.text()).toBe('ok')
  const [url, init] = fetching.mock.lastCall!
  expect(url).toEqual(new URL(`https://${PUBLIC}:8443/path?a=1`))
  expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
    host: 'hooks.example.com:8443',
    'x-key': '1',
  })
  expect(init).toMatchObject({ method: 'POST', body: '{}', tls: { serverName: 'hooks.example.com' } })
})

test('a redirect is followed, but never into the private network', async () => {
  fetching.mockResolvedValueOnce(Response.redirect('/new', 301)).mockResolvedValueOnce(new Response('moved'))
  expect(await (await get('https://example.com/old')).text()).toBe('moved')
  expect(fetching.mock.calls.map(([url]) => url)).toEqual([
    new URL(`https://${PUBLIC}/old`),
    new URL(`https://${PUBLIC}/new`),
  ])

  fetching.mockResolvedValueOnce(Response.redirect(`http://127.0.0.1:${inside.port}`, 302))
  await expect(get('https://example.com')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' })
  expect(fetching).toHaveBeenCalledTimes(3)
})

test('redirects without an end are an error, and those of a POST are left to the caller', async () => {
  fetching.mockImplementation((async () => Response.redirect('/loop', 302)) as unknown as typeof fetch)
  await expect(get('https://example.com/loop')).rejects.toMatchObject({ code: 'TooManyRedirects' })
  fetching.mockClear()
  expect((await get('https://example.com', { method: 'POST' })).status).toBe(302)
  expect(fetching).toHaveBeenCalledTimes(1)
})

test('knocking says where a server is and whether it is there, and sends nothing', async () => {
  leadsTo['two.example.com'] = ['255.255.255.255', '127.0.0.1']
  const signal = AbortSignal.timeout(1_000)
  const knock = (url: string, mayReachPrivate = true) => knockAt(url, { mayReachPrivate, signal })
  const here = { addresses: ['127.0.0.1'], answers: true }
  expect(await knock(`http://127.0.0.1:${inside.port}`)).toEqual(here)
  expect(await knock(`smtp://127.0.0.1:${inside.port}`)).toEqual(here)
  // Nothing listens there, but the machine says so
  expect(await knock('http://127.0.0.1:1')).toEqual(here)
  expect(await knock(`http://two.example.com:${inside.port}`)).toEqual({
    addresses: ['255.255.255.255', '127.0.0.1'],
    answers: true,
  })
  expect(await knock('http://255.255.255.255')).toMatchObject({ answers: false })
  await expect(knock(inside.url.href, false)).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' })
  expect(fetching).not.toHaveBeenCalled()
})
