import { cp, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { launchTracedCommand } from '@vittas/testing/traced-app'
import { $ } from 'bun'

const folderOf = (app: AppName) => join(import.meta.dir, app)
const NEXT = join(import.meta.dir, '../node_modules/next/dist/bin/next')

const environment = { NEXT_TELEMETRY_DISABLED: '1' }

const STANDALONE = join(folderOf('app'), '.next/standalone/packages/sdk-nextjs/tests/app')

/** `cached-app` makes parts of its pages in advance, which has to be on for a whole app */
type AppName = 'app' | 'cached-app'

async function build(app: AppName) {
  await $`node ${NEXT} build`
    .cwd(folderOf(app))
    .env({ ...process.env, ...environment, NODE_ENV: 'production' })
    .quiet()
  // Next.js leaves out the source maps, so whoever makes an image copies them, as our README says
  if (app === 'app')
    await cp(join(folderOf(app), '.next/server'), join(STANDALONE, '.next/server'), { recursive: true })
}

const built: Partial<Record<AppName, Promise<void>>> = {}

/** What the build leaves behind and `next start` does not read */
const LEFTOVERS = /^\.next[\\/](?:cache|dev|standalone)(?:[\\/]|$)/

/**
 * A server writes to its build when it first shows a page that was made in advance. Next.js expects no other one there,
 * so two that start at the same time can read a file that is half written, and make the page again.
 */
async function copyOf(app: AppName, copy: string) {
  await (built[app] ??= build(app))
  const from = folderOf(app)
  const to = join(import.meta.dir, '.built', copy)
  await rm(to, { recursive: true, force: true })
  await cp(from, to, { recursive: true, filter: (path) => !LEFTOVERS.test(relative(from, path)) })
  return to
}

type LaunchOptions = {
  name?: AppName
  runtime?: 'bun' | 'node'
  mode?: 'start' | 'dev' | 'standalone'
  /** The name of a copy of its own, for an app that runs next to others */
  copy?: string
  env?: Record<string, string>
}

async function commandOf({ name = 'app', runtime = 'node', mode = 'start' }: LaunchOptions) {
  if (mode === 'dev') return [runtime, NEXT, 'dev']
  await (built[name] ??= build(name))
  if (mode === 'start') return runtime === 'bun' ? ['bun', '--bun', NEXT, 'start'] : ['node', NEXT, 'start']
  return [runtime, join(STANDALONE, 'server.js')]
}

/** Runs a sample app, which is built once for all tests of a file */
export async function launchNextApp({ env, copy, ...options }: LaunchOptions = {}) {
  const name = options.name ?? 'app'
  const app = await launchTracedCommand({
    command: await commandOf(options),
    cwd: copy ? await copyOf(name, copy) : folderOf(name),
    ready: /✓ Ready in/,
    env: {
      ...environment,
      NODE_ENV: options.mode === 'dev' ? 'development' : 'production',
      ...env,
    },
  })
  // It says that it is ready before it has run `instrumentation.ts`, and lets the first request wait for that
  await fetch(`${app.url}/${name === 'cached-app' ? 'known' : 'static'}`)
  return app
}
