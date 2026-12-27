import { expect, test } from 'bun:test'
import { UptimeCheckInputSchema } from './uptime'

const problemOf = (url: string) =>
  UptimeCheckInputSchema.safeParse({ url, intervalMinutes: 1 }).error?.issues[0]?.message

test('two ways to write an address are the same address', () => {
  const urlOf = (url: string) => UptimeCheckInputSchema.parse({ url, intervalMinutes: 1 }).url
  expect(urlOf(' HTTPS://Shop.example.com ')).toBe('https://shop.example.com/')
  expect(urlOf('https://shop.example.com:443/')).toBe('https://shop.example.com/')
})

test('an address has to be complete, use HTTP and hold no password', () => {
  expect(problemOf('https://shop.example.com/health')).toBeUndefined()
  expect(problemOf('shop.example.com')).toStartWith('Enter the full address')
  expect(problemOf('ftp://shop.example.com')).toStartWith('Enter the full address')
  expect(problemOf('https://me:secret@shop.example.com')).toStartWith('Leave out the username and password')
})
