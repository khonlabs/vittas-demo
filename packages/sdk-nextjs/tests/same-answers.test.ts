import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TracedApp } from '@vittas/testing/traced-app'
import { launchNextApp } from './next-app'

const JSON_BODY = { method: 'POST', headers: { 'content-type': 'application/json' } }

const REQUESTS: (readonly [path: string, init?: RequestInit])[] = [
  ['/'],
  ['/?a=1'],
  ['/static'],
  ['/static', { method: 'HEAD' }],
  ['/static', { method: 'POST' }],
  ['/static', { headers: { rsc: '1' } }],
  ['/static/'],
  ['/client'],
  ['/orders/7'],
  ['/orders/7', { headers: { rsc: '1' } }],
  ['/orders/7', { method: 'HEAD' }],
  ['/orders/a%20b'],
  ['/orders/%E0%A4%A'],
  ['/orders/broken'],
  ['/orders/late'],
  ['/orders/no-title'],
  ['/items/a/b/c'],
  ['/gone'],
  ['/moved'],
  ['/nothing'],
  ['/denied'],
  ['/rewritten'],
  ['/proxy-fails'],
  ['/form'],
  ['/api/orders/7'],
  ['/api/orders/7', { method: 'HEAD' }],
  ['/api/orders/7', { method: 'OPTIONS' }],
  ['/api/orders/7', { method: 'PUT' }],
  ['/api/orders/7', { ...JSON_BODY, body: '{"a":1}' }],
  ['/api/orders/7', { ...JSON_BODY, body: '{"a":' }],
  ['/api/orders/broken'],
  ['/api/stream'],
  ['/api/thrown'],
  ['/api/legacy/7'],
  ['/api/legacy/fails'],
  ['/old/7'],
  ['/old/none'],
  ['/old/fails'],
  ['/old/broken'],
  ['/_next/static/missing.js'],
  ['/_next/image'],
  ['/_next/image?url=/missing.png&w=640&q=75'],
]

/**
 * React sends the parts of a page as they are ready, so the same page comes in another order each time.
 * The digest of an error is made from its stack, which has a line of ours on Bun.
 */
const partsOf = (body: string) =>
  new HTMLRewriter()
    .on('script, template', { element: (script) => void script.remove() })
    .on('div', { element: (div) => void div.removeAndKeepContent() })
    .onDocument({ comments: (comment) => void comment.remove() })
    .transform(body)
    .replaceAll('Loading', '')
    .replaceAll(/"digest":"\d+"/g, 'digest')
    .split(/\n|(?=<)/)
    .toSorted()

async function answerOf({ url }: TracedApp, [path, init]: (typeof REQUESTS)[number]) {
  const response = await fetch(url + path, { redirect: 'manual', ...init })
  const headers = [...response.headers]
    .filter(([name]) => name !== 'date')
    .map((header) => header.join(': '))
    .toSorted((a, b) => a.localeCompare(b))
  return {
    path,
    method: init?.method,
    status: response.status,
    headers,
    body: partsOf(await response.text()),
  }
}

describe.each(['node', 'bun'] as const)('a Next.js app on %s with the SDK', (runtime) => {
  let apps: TracedApp[]
  beforeAll(async () => {
    apps = await Promise.all(
      [undefined, 'OTEL_SDK_DISABLED', 'OWN_OPENTELEMETRY'].map((setting) =>
        launchNextApp({
          runtime,
          copy: `${runtime}-${setting ?? 'traced'}`,
          env: setting ? { [setting]: 'true' } : {},
        }),
      ),
    )
  }, 60_000)
  afterAll(() => Promise.all(apps.map((app) => app[Symbol.asyncDispose]())))

  test('gives every request the same answer as without it, the first time and later', async () => {
    const [traced, plain, beside] = apps as [TracedApp, TracedApp, TracedApp]
    const answersOf = (app: TracedApp) => Promise.all(REQUESTS.map((request) => answerOf(app, request)))
    for (let round = 0; round < 2; round++) {
      const [withSdk, without, besideOwn] = await Promise.all([traced, plain, beside].map(answersOf))
      expect(withSdk!).toEqual(without!)
      expect(besideOwn!).toEqual(without!)
    }
    for (const app of apps) expect(app.logs).not.toContain('[vittas]')
    expect(plain.collector.spans).toEqual([])
  })
})
