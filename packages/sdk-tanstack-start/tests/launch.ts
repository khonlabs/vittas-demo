import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'
import { $ } from 'bun'

const APP = `${import.meta.dir}/app`

/** Builds the sample app once, the way its owner would before a deploy */
export async function buildApp() {
  await $`bun --bun vite build --logLevel error`
    .cwd(APP)
    .env({ ...process.env, NODE_ENV: 'production' })
    .quiet()
}

/** Starts what `buildApp()` made */
export const launchBuiltApp = (runtime: 'bun' | 'node', env: Record<string, string> = {}) =>
  launchTracedApp(`${import.meta.dir}/serve.ts`, {
    runtime,
    env: { ENTRY: `${APP}/dist/server/server.js`, ASSETS: `${APP}/dist/client`, ...env },
  })

/** Starts the app as `vite dev` does, from its source */
export const launchDevApp = (runtime: 'bun' | 'node') =>
  launchTracedApp(`${import.meta.dir}/dev.ts`, { runtime, env: { APP, NODE_ENV: 'development' } })

/** Start encodes values with Seroval, which gives each one the number of its type */
const encode = (value: string | number) =>
  typeof value === 'number' ? { t: 0, s: value } : { t: 1, s: value }
const encodeInput = (data: Record<string, string | number>) => ({
  t: {
    t: 10,
    i: 0,
    p: {
      k: ['data'],
      v: [{ t: 10, i: 1, p: { k: Object.keys(data), v: Object.values(data).map(encode) }, o: 0 }],
    },
    o: 0,
  },
  f: 63,
  m: [],
})

const FROM_BROWSER = { 'x-tsr-serverfn': 'true', 'sec-fetch-site': 'same-origin' }

export type Call = [path: string, init?: RequestInit]

/** Calls server functions the way the browser does */
export async function functionsOf({ url }: TracedApp) {
  const urls = (await (await fetch(`${url}/api/functions`)).json()) as Record<string, string>
  return {
    get(name: string, data?: Record<string, string | number>): Call {
      const payload = data ? `?payload=${encodeURIComponent(JSON.stringify(encodeInput(data)))}` : ''
      return [`${urls[name]!}${payload}`, { headers: FROM_BROWSER }]
    },
    post: (name: string, data: Record<string, string | number>): Call => [
      urls[name]!,
      {
        method: 'POST',
        body: JSON.stringify(encodeInput(data)),
        headers: { ...FROM_BROWSER, 'content-type': 'application/json' },
      },
    ],
    submit(name: string, fields: Record<string, string>): Call {
      const body = new FormData()
      for (const [field, value] of Object.entries(fields)) body.set(field, value)
      return [urls[name]!, { method: 'POST', body, headers: FROM_BROWSER }]
    },
  }
}
