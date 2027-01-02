import { expect, test } from 'bun:test'
import { clientAddressOf } from './client-address'

const PROXY = '172.18.0.5'
const CLIENT = '203.0.113.7'
const behindProxy = (forwardedFor: string | null, address: string | undefined = PROXY) =>
  clientAddressOf({ address, forwardedFor, isBehindProxy: true })

test('without a proxy, only the connection says who someone is', () => {
  for (const address of [CLIENT, '192.168.1.20', '::1'])
    expect(clientAddressOf({ address, forwardedFor: '198.51.100.1', isBehindProxy: false })).toBe(address)
})

test('behind a proxy, the address that the proxy added counts, and not the ones that the caller sent', () => {
  expect(behindProxy(CLIENT)).toBe(CLIENT)
  expect(behindProxy(`198.51.100.1, ${CLIENT}`)).toBe(CLIENT)
  expect(behindProxy('2001:db8::7')).toBe('2001:db8::7')
})

test('whoever goes around the proxy from the internet is known by their own connection', () => {
  // Addresses that are in use, because those for examples don't count as the internet
  for (const address of ['8.8.8.8', '2606:4700:4700::1111'])
    expect(behindProxy('198.51.100.1', address)).toBe(address)
})

test('a proxy that does not say who called it counts as the caller', () => {
  for (const forwardedFor of [null, '', 'unknown', `${CLIENT}, `, `${CLIENT}:5000`])
    expect(behindProxy(forwardedFor)).toBe(PROXY)
})

test('nobody is known once the connection is gone', () => {
  expect(clientAddressOf({ address: undefined, forwardedFor: CLIENT, isBehindProxy: true })).toBeUndefined()
})
