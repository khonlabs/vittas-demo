import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cp, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright'
import { startAiServer } from '../../packages/testing/src/ai-server'

/*
 * Installs from scratch with Docker Compose, then follows the screens like a new user.
 * It has its own project name and ports, so it can run next to a system that is already up without touching its data.
 */

/** Users have this one file and nothing else from the repository, so the test starts it in an empty folder */
const INSTALLATION = await mkdtemp(join(tmpdir(), 'vittas-e2e-'))
await cp(join(import.meta.dir, '../../docker-compose.yml'), join(INSTALLATION, 'docker-compose.yml'))

const WEB = 'http://localhost:3910'
const INGEST = 'http://localhost:4910'
const OWNER = { name: 'Dev', email: 'dev@example.com', password: 'correct-horse-battery' }
const ORGANIZATION = 'Team'
const FRIEND = { name: 'Mali', email: 'mali@example.com', password: 'another-horse-battery' }

const compose = async (...args: string[]) => {
  const run = Bun.spawn(['docker', 'compose', '--project-name', 'vittas-e2e', ...args], {
    cwd: INSTALLATION,
    env: { ...process.env, WEB_PORT: new URL(WEB).port, INGEST_PORT: new URL(INGEST).port },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ])
  if (code !== 0) throw new Error(`docker compose ${args.join(' ')} failed\n${stderr}`)
  return stdout
}
const start = () => compose('up', '--detach', '--wait', 'web', 'ingest', 'worker')

const cited = (text: string) => ({ evidence: ['E1'], text })
/** A model on the user's machine, with one correct answer and one made up */
const ai = startAiServer(({ messages }) =>
  messages.at(-1)!.content.includes('ready')
    ? { ready: true }
    : {
        claims: [
          cited('The app throws `TypeError` while reading the order'),
          cited('Because `redis-cache` is down'),
        ],
        summary: cited('The code that reads a value of the order throws `TypeError`'),
        nextSteps: [cited('Check that the order was found before reading it')],
        unknowns: [],
        cause: 'code',
      },
)

let browser: Browser
let page: Page
/** Opened from another machine, so it shares no cookies with `page` */
let friend: Page
const running: Bun.Subprocess[] = []

type UserApp = {
  /** The folder in `apps/` */
  name: string
  port: number
  /** The option on the connect page */
  choice: string
  /** The file the page says to edit */
  edits?: string
  /** A file that is on the page as a whole */
  creates?: string
  /** What the user makes of the code on the page and the code of that file. Without it, the code from the page goes on top. */
  merge?: (code: string, existing: string) => string
  /** Compiles the app after the edit */
  build?: string
  /** Not on the page when it is the app's usual command */
  launch?: string
}

const ELYSIA: UserApp = {
  name: 'elysia',
  port: 4911,
  choice: 'Elysia',
  edits: 'src/index.ts',
  launch: 'bun src/index.ts',
}
const OTHERS: [string, UserApp, string[]][] = [
  [
    'NestJS',
    { name: 'nestjs', port: 4912, choice: 'NestJS', edits: 'src/app.module.ts', launch: 'bun src/main.ts' },
    ['AuthGuard', 'ParseIntPipe param id', 'OrdersController.find', 'OrdersService.find'],
  ],
  [
    'Hono',
    { name: 'hono', port: 4914, choice: 'Hono', edits: 'src/index.ts', launch: 'bun src/index.ts' },
    ['requireUser', 'handler'],
  ],
  ['Express', { name: 'express', port: 4913, choice: 'OpenTelemetry' }, ['requireUser', '/orders/:id']],
  [
    'Gin',
    {
      name: 'gin',
      port: 4915,
      choice: 'Gin',
      edits: 'main.go',
      merge: (code) => `package main\n\n${code.replace(/\/\/ Your middleware.*/, 'serve(r)')}`,
      build: 'go build -o shop .',
      launch: './shop',
    },
    ['requireUser', 'findOrder'],
  ],
  [
    'Spring Boot',
    {
      name: 'spring',
      port: 4916,
      choice: 'Spring Boot',
      edits: 'pom.xml',
      merge: (code, existing) => {
        const [repositories, dependency] = code.split(/<!--.*-->/)
        return existing.replace('</dependencies>', `${dependency}</dependencies>${repositories}`)
      },
      build: 'mvn --batch-mode --quiet package',
      launch: 'java -jar target/shop.jar',
    },
    ['OrderController.find', 'OrderService.find'],
  ],
  [
    'FastAPI',
    {
      name: 'fastapi',
      port: 4918,
      choice: 'FastAPI',
      edits: 'main.py',
      launch: 'uv run uvicorn main:app --port $PORT',
    },
    ['require_user', 'find_order'],
  ],
  [
    'Django',
    {
      name: 'django',
      port: 4919,
      choice: 'Django',
      edits: 'settings.py',
      launch: 'uv run python manage.py runserver $PORT --noreload',
    },
    ['require_user', 'find_order'],
  ],
  [
    'Flask',
    {
      name: 'flask',
      port: 4922,
      choice: 'Flask',
      edits: 'app.py',
      launch: 'uv run gunicorn app:app --bind 0.0.0.0:$PORT',
    },
    ['require_user', 'find_order'],
  ],
  [
    'Laravel',
    { name: 'laravel', port: 4917, choice: 'Laravel', launch: 'php -S 0.0.0.0:4917 -t public' },
    ['RequireUser', 'OrderController@show'],
  ],
  [
    'ASP.NET Core',
    {
      name: 'aspnet',
      port: 4923,
      choice: 'ASP.NET Core',
      creates: 'nuget.config',
      edits: 'Program.cs',
      merge: (code, existing) => existing.replace(code.split('\n')[0]!, code),
      build: 'dotnet publish --output out',
      launch: 'dotnet out/Shop.dll --urls http://localhost:4923',
    },
    ['RequireUser', 'route handler'],
  ],
]

const codeBlock = (title: string) => page.getByRole('figure', { name: title })
const codeOf = (title: string) => codeBlock(title).locator('pre').innerText()
const hasCode = async (title: string) => (await codeBlock(title).count()) > 0

/** Follows the connect page with an app that doesn't know Vittas. It only uses the text on the page, so a wrong instruction fails the test. */
async function followGuide({ name, port, choice, creates, edits, merge, build, launch }: UserApp) {
  const directory = await mkdtemp(join(tmpdir(), `vittas-e2e-${name}-`))
  await cp(join(import.meta.dir, 'apps', name), directory, { recursive: true })
  await page.getByRole('button', { name: choice, exact: true }).click()
  const env = await codeOf('.env')
  expect(env).toContain(`OTEL_EXPORTER_OTLP_ENDPOINT=${INGEST}`)
  await Bun.write(join(directory, '.env'), env.replace('my-api', name).replace('vt_YOUR_API_KEY', apiKey))
  if (creates) await Bun.write(join(directory, creates), await codeOf(creates))
  if (edits) {
    const file = Bun.file(join(directory, edits))
    const existing = (await file.exists()) ? await file.text() : ''
    const code = await codeOf(edits)
    await file.write(merge ? merge(code, existing) : `${code}\n${existing}`)
  }

  const run = (command: string) =>
    Bun.spawn(['sh', '-c', `exec ${command}`], {
      cwd: directory,
      env: {
        // Bun has loaded this test's own `.env`, but the app may only get values from its own file
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PORT: String(port),
        // The page changes the settings of Go, and those of the person who runs this test have to stay
        GOENV: join(directory, 'go.env'),
        // NuGet would take a package that has the same version from an earlier run
        NUGET_PACKAGES: join(directory, 'packages'),
      },
      stdout: 'ignore',
      stderr: 'inherit',
    })
  const commands = (await hasCode('Terminal')) ? (await codeOf('Terminal')).split('\n') : []
  const start = launch ?? commands.pop()!
  for (const command of build ? [...commands, build] : commands) {
    expect(await run(command).exited).toBe(0)
  }
  running.push(run(start))
}

/** An app takes a few seconds to start and refuses connections until then */
async function callWhenReady({ port }: UserApp, path: string) {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await Bun.sleep(200)) {
    const response = await fetch(`http://localhost:${port}${path}`).catch(() => null)
    if (response) return response
  }
  throw new Error('The test app did not start')
}

/** What opened next to a list, with the list still there */
const panel = () => page.getByRole('dialog')

/** The receiver waits for a trace to complete before writing it, so the list of requests stays empty for a few seconds */
async function openLatestTrace({ name }: UserApp, filter = '') {
  const link = page.getByRole('link', { name: /\/orders\/(:id|{id}|{id:int}|<int:id>)/ }).first()
  for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
    await page.goto(`${WEB}/requests?list=requests&service=${name}${filter}`)
    const found = await link.waitFor({ timeout: 2_000 }).then(
      () => true,
      () => false,
    )
    if (!found) continue
    await page.waitForLoadState('networkidle')
    await link.click()
    await panel().getByRole('link', { name: 'Open full page' }).click()
    // The panel has the same steps without the names of their layers, and stays until the full page is ready
    return panel().waitFor({ state: 'detached' })
  }
  throw new Error(`No trace from ${name}`)
}

/** The key is shown once when the project is created, so the connect page only has a placeholder */
let apiKey: string

beforeAll(async () => {
  await compose('down', '--volumes')
  const [launched] = await Promise.all([chromium.launch(), start()])
  browser = launched
  ;[page, friend] = await Promise.all([browser.newPage(), browser.newPage()])
  page.setDefaultTimeout(20_000)
  friend.setDefaultTimeout(20_000)
}, 180_000)

afterAll(async () => {
  // The standard OpenTelemetry SDK catches SIGTERM without ending the process
  for (const app of running) app.kill('SIGKILL')
  await ai.stop()
  await browser?.close()
  await compose('down', '--volumes')
}, 60_000)

test('the first person signs up and sees what an organization opens, then creates one with a project', async () => {
  await page.goto(WEB)
  await page.getByRole('heading', { name: 'Welcome to Vittas' }).waitFor()
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Name', { exact: true }).fill(OWNER.name)
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Create account' }).click()

  await page.getByRole('link', { name: 'Do this later' }).click()
  await page.getByRole('heading', { name: 'Create an organization to start' }).waitFor()
  await page.getByRole('link', { name: 'Issues', disabled: true }).waitFor()
  await page.goto(`${WEB}/issues`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Create organization' }).click()
  await page.getByLabel('Organization name').fill(ORGANIZATION)
  await page.getByRole('button', { name: 'Create organization' }).click()

  await page.getByRole('heading', { name: 'Create your first project' }).waitFor()
  await page.getByLabel('Project name').fill('Shop')
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.getByText('Waiting for the first trace').waitFor()
})

test('an Elysia app that follows the page sends a trace, the page leads to it, and Advanced shows its layers', async () => {
  apiKey = /x-vittas-key=(\S+)/.exec(await codeOf('.env'))![1]!
  await followGuide(ELYSIA)
  expect((await callWhenReady(ELYSIA, '/orders/1')).status).toBe(200)

  await page.getByText('Your first trace is here').waitFor()
  await page.getByRole('link', { name: 'Open this trace' }).click()
  await page.getByRole('heading', { name: 'GET /orders/:id', level: 1 }).waitFor()
  await page.getByText('Your code').first().waitFor()
  await page.getByRole('button', { name: 'Advanced' }).click()
  await page.getByRole('button', { name: 'With adapter' }).waitFor()
  const steps = await page.getByRole('tree').innerText()
  expect(steps).toContain('requireUser')
  expect(steps).toContain('handler')
  await page.getByRole('button', { name: `${ORGANIZATION} / Shop` }).click()
  await page.getByRole('menuitemradio', { name: 'Shop Elysia' }).waitFor()
  await page.keyboard.press('Escape')
})

test('a failed request shows the error and the line of code', async () => {
  expect((await callWhenReady(ELYSIA, '/orders/0')).status).toBe(500)
  await openLatestTrace(ELYSIA, '&status=error')
  await page.getByRole('heading', { name: 'TypeError' }).waitFor()
  expect(await page.getByRole('complementary').innerText()).toContain('src/index.ts')
})

test('requests open next to their list, which waits until the panel closes, even after a visit to the full page', async () => {
  // The shortest range is read again every 10 seconds
  await page.goto(`${WEB}/requests?list=requests&range=5m&service=${ELYSIA.name}`)
  await page.waitForLoadState('networkidle')
  const rows = page.locator('table').getByRole('link', { name: '/orders/:id' })
  const before = await rows.count()
  await rows.first().click()
  await panel().getByRole('heading', { name: 'GET /orders/:id', level: 1 }).waitFor()
  const first = page.url()
  await rows.last().click()
  await page.waitForURL((url) => url.href !== first)

  await callWhenReady(ELYSIA, '/orders/1')
  await panel().getByRole('link', { name: 'Open full page' }).click()
  await page.getByRole('button', { name: 'Share' }).waitFor()
  // Long enough for the trace to be written, and for the list to read it
  await Bun.sleep(15_000)
  await page.getByRole('main').getByRole('link', { name: 'Requests' }).click()
  await panel().waitFor()
  expect(await rows.count()).toBe(before)

  await page.goBack()
  await panel().waitFor({ state: 'detached' })
  await rows.nth(before).waitFor()
}, 60_000)

test('what the app writes to its log leads to the request, and its memory shows without any setup', async () => {
  await page.goto(`${WEB}/logs`)
  await page.waitForLoadState('networkidle')
  await page.getByText('Found order 1').first().click()
  await page.getByRole('link', { name: 'Open the request that wrote this' }).click()
  await panel().getByRole('heading', { name: 'GET /orders/:id', level: 1 }).waitFor()
  await panel().getByRole('list', { name: 'Logs of this request' }).getByText('Found order 1').waitFor()

  await page.goto(`${WEB}/metrics`)
  // Metrics are sent every 30 seconds, and the page updates on its own
  await page.getByRole('link', { name: 'Memory' }).click({ timeout: 75_000 })
  await page.getByRole('img', { name: 'Memory over time' }).waitFor()
}, 90_000)

type AlertMessage = { test: boolean; issues: { title: string }[] }
/** Stands in for the chat of a team, on the machine that Vittas runs on */
const receiveAlerts = (received: AlertMessage[]) =>
  Bun.serve({
    port: 4920,
    async fetch(request) {
      received.push((await request.json()) as AlertMessage)
      return new Response()
    },
  })

test('a rule made from a template only needs a destination and watches every project', async () => {
  const received: AlertMessage[] = []
  using receiver = receiveAlerts(received)
  await page.goto(`${WEB}/alerts`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'New issues', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'Create rule' })
  await form.getByRole('button', { name: 'Add a destination' }).click()
  const added = page.getByRole('dialog', { name: 'Add a destination' })
  await added.getByLabel('Name', { exact: true }).fill('#backend')
  await added.getByLabel('Webhook URL').fill(`http://host.docker.internal:${receiver.port}`)
  await added.getByRole('button', { name: 'Send a test' }).click()
  await added.getByText('Sent. Check that it arrived.').waitFor()
  expect(received).toMatchObject([{ test: true }])
  await added.getByRole('button', { name: 'Add destination' }).click()

  // The new destination is chosen already
  await form.getByRole('checkbox', { name: /#backend/, checked: true }).waitFor()
  await form.getByRole('button', { name: 'Create rule' }).click()
  await page.getByRole('article').getByText('All routes of all projects').waitFor()
})

test.each(OTHERS)(
  'a %s app connects from the connect page and shows its own steps',
  async (_, app, steps) => {
    await page.goto(`${WEB}/settings/connect`)
    await page.waitForLoadState('networkidle')
    await followGuide(app)
    expect((await callWhenReady(app, '/orders/1')).status).toBe(200)
    await openLatestTrace(app)
    const tree = page.getByRole('tree')
    await tree.waitFor()
    const seen = await tree.innerText()
    for (const step of steps) expect(seen).toContain(step)
  },
)

test('an address that no page has says so, and the menu next to it still works', async () => {
  await page.goto(`${WEB}/settings/nothing-here`)
  await page.getByRole('heading', { name: "We can't find that page" }).waitFor()
  await page.getByRole('link', { name: 'Requests', exact: true }).click()
  await page.getByRole('heading', { name: 'Requests', level: 1 }).waitFor()
})

test('reloading right after creating a project stays with it, and a new key takes the place of the one that is gone', async () => {
  await page.goto(`${WEB}/projects/new`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Project name').fill('Payments')
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.getByRole('heading', { name: 'Connect your app to Payments' }).waitFor()
  const first = await codeOf('.env')
  expect(first).not.toContain('vt_YOUR_API_KEY')

  await page.reload()
  await page.waitForLoadState('networkidle')
  await page.getByRole('heading', { name: 'Connect your app to Payments' }).waitFor()
  expect(await codeOf('.env')).toContain('vt_YOUR_API_KEY')
  await page.getByRole('button', { name: 'Create a new one in this file' }).click()
  await page.getByText('Lost the API key?').waitFor({ state: 'detached' })
  const second = await codeOf('.env')
  expect(second).not.toContain('vt_YOUR_API_KEY')
  expect(second).not.toBe(first)
})

test('names as long as an app can make them never push a page wider than a phone', async () => {
  const service = 'reservation'.repeat(10)
  const route = `/${'confirmation'.repeat(12)}/:id`
  const type = `${'Company.Product.Warehouse.'.repeat(5)}ReservationException`
  const attributes = (values: Record<string, string>) =>
    Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }))
  const now = Date.now()
  const at = (ms: number) => String(BigInt(now + ms) * 1_000_000n)
  const traceId = crypto.randomUUID().replaceAll('-', '')
  const response = await fetch(`${INGEST}/v1/traces`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vittas-key': /x-vittas-key=(\S+)/.exec(await codeOf('.env'))![1]!,
    },
    body: JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: attributes({ 'service.name': service }) },
          scopeSpans: [
            {
              spans: [
                {
                  traceId,
                  spanId: traceId.slice(16),
                  name: `GET ${route}`,
                  kind: 2,
                  startTimeUnixNano: at(-50),
                  endTimeUnixNano: at(0),
                  attributes: attributes({
                    'http.request.method': 'GET',
                    'http.route': route,
                    'http.response.status_code': '500',
                  }),
                  status: { code: 2 },
                  events: [
                    {
                      name: 'exception',
                      timeUnixNano: at(-10),
                      attributes: attributes({
                        'exception.type': type,
                        'exception.message': 'x'.repeat(300),
                        'exception.stacktrace': `${type}: x\n    at ${type}.create (/app/src/${'warehouse/'.repeat(12)}create.ts:4:2)`,
                      }),
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
  })
  expect(response.status).toBe(200)
  await page.getByText('Your first trace is here').waitFor()

  const size = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 844 })
  const fits = async () => {
    await page.waitForLoadState('networkidle')
    return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  }
  // The worker groups new errors within a minute
  const error = page.getByRole('main').locator('a[href^="/errors/"]')
  for (const deadline = Date.now() + 90_000; Date.now() < deadline && !(await error.count());) {
    await page.goto(`${WEB}/issues?project=payments`)
    await page.waitForLoadState('networkidle')
  }
  const errorPage = new URL((await error.getAttribute('href'))!, WEB).pathname
  const wide: string[] = []
  for (const view of ['normal', 'advanced']) {
    await page.context().addCookies([{ name: 'view', value: view, url: WEB }])
    for (const path of ['/', '/issues', '/requests', '/logs', '/deploys', `/traces/${traceId}`, errorPage]) {
      await page.goto(`${WEB}${path}?project=payments`)
      if (!(await fits())) wide.push(`${path} in ${view}`)
    }
  }
  await page.context().clearCookies({ name: 'view' })
  expect(wide).toEqual([])

  // Nor do they push the numbers next to them out of sight, or hide which address is meant
  await page.goto(`${WEB}/requests?project=payments&by=route`)
  const requests = await page.getByRole('columnheader', { name: 'Requests' }).boundingBox()
  expect(requests!.x + requests!.width).toBeLessThanOrEqual(390)
  await page.goto(`${WEB}/uptime?project=payments`)
  await page.waitForLoadState('networkidle')
  const address = `localhost:1/${'warehouse/'.repeat(8)}health`
  await page.getByLabel('Address', { exact: true }).fill(`http://${address}`)
  await page.getByRole('button', { name: 'Add address' }).click()
  const link = page.getByRole('link', { name: address })
  await link.waitFor()
  expect(await link.evaluate((shown) => shown.scrollWidth <= shown.clientWidth)).toBe(true)
  await page.setViewportSize(size)
}, 150_000)

test('a project without an API key leads to creating one, and the steps then have it filled in', async () => {
  await page.goto(`${WEB}/settings/api-keys?project=payments`)
  await page.waitForLoadState('networkidle')
  for (const name of ['First key', 'Key 2']) {
    await page.getByRole('button', { name: `Revoke ${name}` }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Revoke key' }).click()
    await page.getByRole('button', { name: `Revoke ${name}` }).waitFor({ state: 'detached' })
  }
  await page.getByRole('heading', { name: 'No API keys yet' }).waitFor()

  await page.getByRole('link', { name: 'Connect', exact: true }).click()
  await page.getByRole('heading', { name: 'Create an API key first' }).waitFor()
  expect(await codeOf('.env')).toContain('vt_YOUR_API_KEY')
  await page.getByRole('link', { name: 'Create an API key' }).click()
  await page.getByLabel('Name', { exact: true }).fill('production')
  await page.getByRole('button', { name: 'Create key' }).click()
  const secret = await page.getByRole('status').getByRole('code').innerText()
  await page.getByRole('link', { name: 'Connect an app' }).click()
  await page.getByRole('heading', { name: 'Connect an app' }).waitFor()
  expect(await codeOf('.env')).toContain(`x-vittas-key=${secret}`)

  await page.goto(`${WEB}/settings/project?project=payments`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('button', { name: 'Delete project' }).click()
  await page.getByLabel('Type Payments to confirm').fill('Payments')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete project' }).click()
  await page.getByRole('button', { name: `${ORGANIZATION} / Shop` }).waitFor()
})

test('AI on the same machine explains an error, every claim opens its evidence, and a made-up claim is hidden', async () => {
  await page.goto(`${WEB}/organization/ai`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Provider').click()
  await page.getByRole('option', { name: 'Self-hosted model' }).click()
  const address = page.getByLabel('Server address')
  // The page suggests the address of Ollama on the same machine, and the test only changes the port
  await address.fill((await address.inputValue()).replace('11434', new URL(ai.baseUrl).port))
  await page.getByLabel('Model').fill('demo')
  await page.getByRole('button', { name: 'Test and save' }).click()
  await page.getByText('Connected', { exact: true }).waitFor()

  await page.goto(`${WEB}/issues`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'TypeError' }).click()
  await page.getByRole('button', { name: 'Explain this issue' }).click()
  await page.getByText('while reading the order').waitFor()
  expect(await page.getByText('redis-cache').count()).toBe(0)

  await page.getByRole('button', { name: 'Evidence: TypeError' }).first().click()
  await panel().last().getByText('src/index.ts').first().waitFor()
  await page.keyboard.press('Escape')
})

test('a public link shows one error to someone without an account, until it is deleted', async () => {
  await page.goto(`${WEB}/issues`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'TypeError' }).click()
  await panel().getByRole('link', { name: 'Open full page' }).click()
  await page.getByRole('button', { name: 'Share' }).click()
  await page.getByRole('menuitem', { name: 'Create a public link' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create public link' }).click()
  const link = await dialog.getByRole('status').getByRole('code').innerText()

  await friend.goto(link)
  await friend.getByRole('heading', { name: 'TypeError', level: 1 }).waitFor()
  await friend.getByText('src/index.ts').first().waitFor()
  expect(await friend.getByRole('navigation').count()).toBe(0)

  await dialog.getByRole('link', { name: 'Public links' }).click()
  await page.getByRole('button', { name: 'Delete the link to TypeError' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete link' }).click()
  await page.getByText('No page of this project is public').waitFor()
  expect((await friend.goto(link))?.status()).toBe(404)
})

test('a resolved error reopens on its own when it happens again, and the rule about new issues tells it', async () => {
  const received: AlertMessage[] = []
  using _ = receiveAlerts(received)
  await page.goto(`${WEB}/issues`)
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'TypeError' }).click()
  await page.getByRole('button', { name: 'Resolve', exact: true }).click()
  await page.getByText('TypeError: Resolved').waitFor()

  await callWhenReady(ELYSIA, '/orders/0')
  // Wait for the trace to complete and for one more worker run
  await Bun.sleep(25_000)
  await page.goto(`${WEB}/issues`)
  await page.getByText('Came back').waitFor()
  await page.getByText('2 times').filter({ visible: true }).waitFor()

  await page.goto(`${WEB}/alerts`)
  // The page updates on its own, twice a minute
  await page
    .getByRole('article')
    .getByText(/^Last message sent/)
    .waitFor({ timeout: 75_000 })
  expect(received).toMatchObject([{ test: false, issues: [{ title: expect.stringContaining('TypeError') }] }])
}, 150_000)

test('adding an email gives a link, and a friend opens it, creates an account and sees the projects', async () => {
  await page.goto(`${WEB}/organization/members`)
  await page.waitForLoadState('networkidle')
  const copy = page.getByRole('button', { name: `Copy invite link for ${FRIEND.email}` })
  expect(await copy.count()).toBe(0)
  await page.getByLabel('Email of the person to invite').fill(FRIEND.email)
  await page.getByRole('button', { name: 'Add email' }).click()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await copy.click()
  const link = await page.evaluate(() => navigator.clipboard.readText())

  await friend.goto(link)
  await friend.waitForLoadState('networkidle')
  await friend.getByRole('heading', { name: `${OWNER.name} invited you to ${ORGANIZATION}` }).waitFor()
  await friend.getByLabel('Name', { exact: true }).fill(FRIEND.name)
  await friend.getByLabel('Password').fill(FRIEND.password)
  await friend.getByRole('button', { name: 'Create account and join' }).click()
  await friend.getByRole('button', { name: `${ORGANIZATION} / Shop` }).waitFor()
})

test('an AI assistant can read the projects after the friend signs in and allows it', async () => {
  const refused = await fetch(`${WEB}/mcp`, { method: 'POST' })
  expect(refused.status).toBe(401)
  expect(refused.headers.get('www-authenticate')).toContain(`${WEB}/.well-known/oauth-protected-resource/mcp`)

  using assistant = Bun.serve({ port: 4921, fetch: () => new Response('You can close this page') })
  const redirect_uri = `http://localhost:${assistant.port}/callback`
  const metadata = await (await fetch(`${WEB}/.well-known/oauth-authorization-server`)).json()
  const registration = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test assistant',
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
    }),
  })
  const { client_id } = await registration.json()
  const code_verifier = 'a-verifier-that-only-this-assistant-knows-0123456789'
  const request = { client_id, redirect_uri, resource: `${WEB}/mcp` }

  const code_challenge = new Bun.CryptoHasher('sha256').update(code_verifier).digest('base64url')
  const pkce = { code_challenge, code_challenge_method: 'S256', response_type: 'code' }
  await friend.goto(`${metadata.authorization_endpoint}?${new URLSearchParams({ ...request, ...pkce })}`)
  await friend.waitForLoadState('networkidle')
  await friend.getByRole('heading', { name: 'Allow Test assistant to read Vittas?' }).waitFor()
  await friend.getByRole('button', { name: 'Allow', exact: true }).click()
  await friend.waitForURL(`${redirect_uri}*`)
  const code = new URL(friend.url()).searchParams.get('code')!

  const token = await fetch(metadata.token_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ ...request, grant_type: 'authorization_code', code, code_verifier }),
  })
  const { access_token } = await token.json()
  const listProjects = () =>
    fetch(`${WEB}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${access_token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} },
      }),
    })
  expect(await (await listProjects()).text()).toContain('Shop')

  await friend.goto(`${WEB}/account/mcp`)
  await friend.waitForLoadState('networkidle')
  await friend.getByRole('button', { name: 'Disconnect Test assistant' }).click()
  await friend.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click()
  await friend.getByText('Disconnected Test assistant').waitFor()
  expect((await listProjects()).status).toBe(401)
})

test('an invited friend can look but not change anything, until the owner makes them an admin', async () => {
  const rule = friend.getByRole('article').getByRole('heading', { name: 'New issues' })
  const create = friend.getByRole('button', { name: 'Create rule' })
  await friend.goto(`${WEB}/alerts`)
  await rule.waitFor()
  expect(await create.count()).toBe(0)
  expect(await friend.getByText('Not watched yet').count()).toBe(0)
  expect(await friend.getByRole('link', { name: 'Connect' }).count()).toBe(0)

  await page.goto(`${WEB}/organization/members`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel(`Role of ${FRIEND.name}`).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await page.getByText(`Role of ${FRIEND.name} changed to admin`).waitFor()

  await friend.reload()
  await rule.waitFor()
  await create.waitFor()
})

test('a new organization can try the sample data, outsiders cannot see it, and both can be deleted in that order', async () => {
  await friend.goto(`${WEB}/organizations/new`)
  await friend.waitForLoadState('networkidle')
  await friend.getByLabel('Organization name').fill('Mali Studio')
  await friend.getByRole('button', { name: 'Create organization' }).click()
  await friend.getByRole('button', { name: 'Try the sample data' }).click()
  const sampleData = friend.getByRole('button', { name: 'Sample data', exact: true })
  await sampleData.waitFor({ timeout: 60_000 })
  await friend.getByRole('link', { name: 'POST /orders failures rose' }).click()
  await friend.getByRole('link', { name: 'Open example trace' }).first().waitFor()

  const sample = new URL(friend.url()).searchParams.get('project')
  expect((await page.request.get(`${WEB}/api/projects/${sample}/overview?range=6h`)).status()).toBe(404)

  // Another page of a long list is read from its first row, and not from where the last one ended
  await friend.goto(`${WEB}/requests?project=${sample}&list=requests`)
  await friend.waitForLoadState('networkidle')
  await friend.getByRole('button', { name: 'Next' }).click()
  await friend.getByText(/^26–50 of/).waitFor()
  expect((await friend.getByRole('table').boundingBox())!.y).toBeWithin(0, 200)

  await friend.getByRole('button', { name: /^Mali Studio/ }).click()
  await friend.getByRole('menuitem', { name: 'Organization settings' }).click()
  await friend.getByText('Move or delete its project first').waitFor()
  expect(await friend.getByRole('button', { name: 'Delete organization' }).count()).toBe(0)

  await friend.goto(`${WEB}/?project=${sample}`)
  await friend.waitForLoadState('networkidle')
  await sampleData.click()
  // A screen reader says what has opened
  await friend.getByRole('dialog', { name: 'Sample data' }).waitFor()
  await friend.getByRole('button', { name: 'Delete', exact: true }).click()
  await friend.getByRole('button', { name: 'Delete sample data' }).click()
  await friend.getByRole('heading', { name: 'Mali Studio has no projects yet' }).waitFor()
  await friend.waitForLoadState('networkidle')

  await friend.getByRole('link', { name: 'Settings', exact: true }).click()
  await friend.getByRole('button', { name: 'Delete organization' }).click()
  await friend.getByLabel('Type Mali Studio to confirm').fill('Mali Studio')
  await friend.getByRole('dialog').getByRole('button', { name: 'Delete organization' }).click()
  await friend.getByRole('button', { name: `${ORGANIZATION} / Shop` }).waitFor()
}, 90_000)

test('a forgotten password can be reset with a command on the server', async () => {
  const output = await compose('exec', '-T', 'web', 'bun', 'apps/web/dist/reset-password.js', FRIEND.email)
  const link = /http\S+/.exec(output)![0]
  expect(new URL(link).origin).toBe(WEB)
  await friend.goto(link)
  await friend.waitForLoadState('networkidle')
  await friend.getByLabel('New password').fill('brand-new-password')
  await friend.getByRole('button', { name: 'Save and sign in' }).click()
  await friend.getByRole('button', { name: `${ORGANIZATION} / Shop` }).waitFor()
})

/** Opens the list of every request, and returns how many there are */
async function countRequests() {
  await page.goto(`${WEB}/requests?list=requests`)
  const button = page.getByRole('button', { name: /^All requests [1-9]/ })
  await button.waitFor()
  const [count] = /\d+$/.exec(await button.innerText())!
  return Number(count)
}

test('after stopping and starting everything, the data is still there and nobody has to sign in again', async () => {
  const before = await countRequests()
  await compose('down')
  await start()
  expect(await countRequests()).toBe(before)
})

test('everything can be exported, and comes back in a new installation, also for apps that kept their API key', async () => {
  const PASSWORD = 'a password for the file'
  const before = await countRequests()
  await page.goto(`${WEB}/server/transfer`)
  await page.waitForLoadState('networkidle')
  await page.getByLabel('Password for the file').fill(PASSWORD)
  await page.getByLabel('Password again').fill(PASSWORD)
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const download = await downloading
  await page.getByText('Vittas has sent the whole file').waitFor()
  const file = join(INSTALLATION, download.suggestedFilename())
  await download.saveAs(file)

  await compose('down', '--volumes')
  await start()
  await page.goto(WEB)
  await page.getByRole('heading', { name: 'Welcome to Vittas' }).waitFor()
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Import an export' }).click()
  await page.getByLabel('File', { exact: true }).setInputFiles(file)
  await page.getByLabel('Password of the file').fill(PASSWORD)
  await page.getByRole('button', { name: 'See what is inside' }).click()
  await page.getByText(ORGANIZATION, { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByText('Everything is back').waitFor()
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('button', { name: `${ORGANIZATION} / Shop` }).waitFor()

  expect(await countRequests()).toBe(before)
  // For up to 30 seconds, the receiver remembers that it did not know the key
  for (const deadline = Date.now() + 60_000; (await countRequests()) === before; await Bun.sleep(1_000)) {
    if (Date.now() > deadline) throw new Error('Nothing arrived from the app after the import')
    await callWhenReady(ELYSIA, '/orders/1')
  }
})
