import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { TracedApp } from '@vittas/testing/traced-app'
import { buildApp, type Call, functionsOf, launchBuiltApp } from './launch'

const signedIn = { headers: { authorization: 'Bearer ok' } }

const REQUESTS: Call[] = [
  ['/'],
  ['/', { method: 'HEAD' }],
  ['/', { method: 'POST', body: 'x' }],
  ['/', { headers: { 'x-closed': '1' } }],
  ['/orders/7'],
  ['/orders/7/'],
  ['/orders/404'],
  ['/orders/301'],
  ['/orders/500'],
  ['/orders/5000'],
  ['/orders/not-a-number'],
  ['/account'],
  ['/account?signedIn=1'],
  ['/stream'],
  ['/stream?broken=true'],
  ['/broken'],
  ['/browser-only'],
  ['/both'],
  ['/both', { headers: { accept: 'application/json' } }],
  ['/nope'],
  ['/ไทย'],
  ['/%E0%A4%A'],
  ['/pages/loaded'],
  ['/pages/before-error'],
  ['/pages/before-redirect'],
  ['/pages/before-missing'],
  ['/pages/loader-nothing'],
  ['/pages/loader-text'],
  ['/pages/loader-status'],
  ['/api/orders/7'],
  ['/api/orders/7', signedIn],
  ['/api/orders/7', { ...signedIn, method: 'HEAD' }],
  ['/api/orders/7', { ...signedIn, method: 'PUT' }],
  ['/api/orders/7', { ...signedIn, method: 'POST', body: '{"a":1}' }],
  ['/api/orders/7', { ...signedIn, method: 'POST', body: '{"a":' }],
  ['/api/orders/7', { ...signedIn, method: 'DELETE' }],
  ['/api/export'],
  ['/api/cases/status'],
  ['/api/cases/header'],
  ['/api/cases/cookies'],
  ['/api/cases/thrown'],
  ['/api/cases/text'],
  ['/api/cases/nothing'],
  ['/api/cases/cause'],
  ['/api/cases/redirect'],
  ['/api/cases/behind'],
  ['/api/cases/status', { headers: { 'x-refused': '1' } }],
  ['/api/cases/status', { method: 'PATCH' }],
  ['/api/cases/status', { method: 'POST' }],
  ['/_serverFn/unknown'],
]

const FUNCTIONS = [
  'returnsNothing',
  'throwsNothing',
  'throwsText',
  'throwsResponse',
  'returnsResponse',
  'yields',
  'streams',
  'setsStatus',
  'isRefused',
  'isRecovered',
  'catches',
  'succeedsAlone',
  'failsAlone',
  'throwsOddMessage',
  'throwsProxy',
]

/** What a server says about when it answered */
const CHANGING = new Set(['date'])

async function answerOf({ url }: TracedApp, [path, init]: Call) {
  const asked = { path, method: init?.method }
  const response = await fetch(url + path, { ...init, redirect: 'manual' }).catch(
    (error: { code: string }) => error.code,
  )
  if (typeof response === 'string') return { ...asked, failed: response }
  const headers = [...response.headers]
    .filter(([name]) => !CHANGING.has(name))
    .map((header) => header.join(': '))
    .toSorted((a, b) => a.localeCompare(b))
  const body = await response.text()
  // Pages say when their data was loaded, and each server has a port of its own
  const stable = body.replaceAll(/\bu:\d{13}/g, 'u:0').replaceAll(url, '')
  return { ...asked, status: response.status, headers, body: stable }
}

beforeAll(buildApp)

describe.each(['bun', 'node'] as const)('a TanStack Start app with the SDK, on %s', (runtime) => {
  let traced: TracedApp
  let plain: TracedApp
  beforeAll(async () => {
    ;[traced, plain] = await Promise.all([
      launchBuiltApp(runtime),
      launchBuiltApp(runtime, { OTEL_SDK_DISABLED: 'true' }),
    ])
  })
  afterAll(() => Promise.all([traced, plain].map((app) => app[Symbol.asyncDispose]())))

  test('every request gets the same answer as without it, the first time and later', async () => {
    const { get, post, submit } = await functionsOf(plain)
    const requests: Call[] = [
      ...REQUESTS,
      ...FUNCTIONS.map((name) => get(name)),
      ...[7, 301, 404, 500, 5_000, 'x'].map((id) => get('getOrder', { id })),
      post('payOrder', { id: 7 }),
      post('payOrder', { id: 500 }),
      submit('readsForm', { name: 'Mali' }),
      submit('readsForm', {}),
      // Without the headers that a browser sends
      [get('getOrder')[0]],
      [get('getOrder')[0], { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }],
    ]
    for (let round = 0; round < 2; round++) {
      // One after the other, because one of the functions fails every second time
      const answersOf = async (app: TracedApp) => {
        const answers = []
        for (const request of requests) answers.push(await answerOf(app, request))
        return answers
      }
      const [withSdk, without] = await Promise.all([answersOf(traced), answersOf(plain)])
      expect(withSdk).toEqual(without)
    }
    expect(traced.logs).not.toContain('[vittas]')
  })
})
