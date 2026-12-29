import { expect, test } from 'bun:test'
import { ADAPTERS } from '@vittas/semantics'
import { guideFor, type Snippet } from '.'

const LOCAL = 'http://localhost:4318'

const snippetsOf = (...guide: Parameters<typeof guideFor>): Snippet[] =>
  guideFor(...guide).flatMap(({ snippets }) =>
    Array.isArray(snippets) ? snippets : Object.values(snippets).flat(),
  )

const titlesOf = (endpoint: string) => snippetsOf('spring', endpoint).map(({ title }) => title)

test.each(ADAPTERS)('the SDK for %s is installed from the server that shows the guide', (adapter) => {
  const endpoint = 'https://vittas.example.com'
  expect(snippetsOf(adapter, endpoint)[0]!.code).toContain(`${endpoint}/sdk/`)
})

test('Maven is only told to allow an address that it would refuse', () => {
  expect(titlesOf('http://10.0.0.4:4318')).toContain('~/.m2/settings.xml')
  expect(titlesOf(LOCAL)).not.toContain('~/.m2/settings.xml')
  expect(titlesOf('https://vittas.example.com')).not.toContain('~/.m2/settings.xml')
})

test('Composer is only told to allow an address without HTTPS', () => {
  const allows = (endpoint: string) =>
    snippetsOf('laravel', endpoint)[0]!.code.includes('composer config secure-http false')
  expect(allows(LOCAL)).toBe(true)
  expect(allows('https://vittas.example.com')).toBe(false)
})

test('NuGet is only told to allow an address without HTTPS', () => {
  const allows = (endpoint: string) =>
    snippetsOf('aspnet', endpoint)[0]!.code.includes('allowInsecureConnections="true"')
  expect(allows(LOCAL)).toBe(true)
  expect(allows('https://vittas.example.com')).toBe(false)
})

test('Gradle is only told to allow an address without HTTPS', () => {
  const allows = (endpoint: string) =>
    snippetsOf('spring', endpoint).some(({ code }) => code.includes('setAllowInsecureProtocol(true)'))
  expect(allows(LOCAL)).toBe(true)
  expect(allows('https://vittas.example.com')).toBe(false)
})
