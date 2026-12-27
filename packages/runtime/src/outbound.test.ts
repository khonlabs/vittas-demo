import { afterAll, afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test'
import dns from 'node:dns/promises'
import { outbound } from './outbound'

/** Something next to Vittas that only the operator may reach, such as its database */
const inside = Bun.serve({ port: 0, fetch: () => new Response('secret') })
afterAll(() => inside.stop(true))

let lookup: Mock<(host: string) => Promise<{ address: string }[]>>
let fetching: Mock<typeof fetch>
beforeEach(() => {
  lookup = spyOn(dns, 'lookup') as unknown as typeof lookup
  fetching = spyOn(globalThis, 'fetch')
})
afterEach(() => {
  lookup.mockRestore()
  fetching.mockRestore()
})

const PUBLIC = '93.184.216.34'
const leadsTo = (...addresses: string[]) =>
  lookup.mockResolvedValue(addresses.map((address) => ({ address })))
const get = outbound(false)

test('an organization of the operator reaches what is next to Vittas', async () => {
  expect(await (await outbound(true)(inside.url)).text()).toBe('secret')
})

test.each([
  ['its name', () => `http://localhost:${inside.port}`],
  ['its address', () => `http://127.0.0.1:${inside.port}`],
  ['another way to write its address', () => `http://2130706433:${inside.port}`],
  ['its IPv6 address', () => `http://[::1]:${inside.port}`],
  ['an IPv4 address inside of an IPv6 address', () => `http://[::ffff:127.0.0.1]:${inside.port}`],
  ['a machine in the same network', () => 'http://10.0.0.5'],
  ['the metadata of a cloud server', () => 'http://169.254.169.254/latest/meta-data'],
])('nobody else gets in through %s', async (_, url) => {
  await expect(get(url())).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' })
  expect(fetching).not.toHaveBeenCalled()
})

test('a name that leads to a private address among others is refused', async () => {
  leadsTo(PUBLIC, '192.168.1.10')
  await expect(get('https://hooks.example.com')).rejects.toThrow('private network')
  expect(fetching).not.toHaveBeenCalled()
})

test('a request goes to the address that was checked, and still names the host that the user entered', async () => {
  leadsTo(PUBLIC)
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
  leadsTo(PUBLIC)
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
  leadsTo(PUBLIC)
  fetching.mockImplementation((async () => Response.redirect('/loop', 302)) as unknown as typeof fetch)
  await expect(get('https://example.com/loop')).rejects.toMatchObject({ code: 'TooManyRedirects' })
  fetching.mockClear()
  expect((await get('https://example.com', { method: 'POST' })).status).toBe(302)
  expect(fetching).toHaveBeenCalledTimes(1)
})
