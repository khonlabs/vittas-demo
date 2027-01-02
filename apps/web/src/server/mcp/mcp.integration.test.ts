import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import {
  Client,
  type OAuthClientInformationFull,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type OAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client'
import type { AssistantRequest, Assistants } from '@vittas/contracts'
import { createOrganization, createProject, createSettings, schema } from '@vittas/postgres'
import { createLogger, createSealer } from '@vittas/runtime'
import {
  createTestDatabases,
  createTestProject,
  exceptionIn,
  logLine,
  metricPoint,
  requestSpan,
  storeErrorIssue,
  storeLogs,
  storeMetrics,
  storeTrace,
  TEST_SECRET,
} from '@vittas/testing'
import { eq } from 'drizzle-orm'
import { createApp } from '../app'
import { createAuth } from '../auth'
import type { Context } from '../context'
import { renameProject } from '../queries/projects'
import { createSelfCheck } from '../self-check'
import { mcpAddress } from './address'
import { createMcpEndpoint } from './endpoint'

/* A real MCP client connects over HTTP, the way Claude or ChatGPT does, while a person signs in and allows it. */

const PASSWORD = 'correct-horse-battery'
const CALLBACK = 'https://assistant.example/callback'
/** The documents in which Claude describes itself, as they were on claude.ai in December 2026 */
const DOCUMENTS: Record<string, object> = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': {
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    client_name: 'Claude',
    client_uri: 'https://claude.ai',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  },
  'https://claude.ai/oauth/claude-code-client-metadata': {
    client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
    client_name: 'Claude Code',
    client_uri: 'https://claude.ai',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    application_type: 'native',
    token_endpoint_auth_method: 'none',
  },
}

let db: Awaited<ReturnType<typeof createTestDatabases>>
let web: ReturnType<typeof Bun.serve>
let mcpUrl: string

/** Vittas as a whole, on a real port. The addresses in OAuth have to be the ones that the client really reaches. */
async function start(secret: string, port = 0) {
  let answer = (_: Request): Promise<Response> | Response => new Response(null, { status: 503 })
  const server = Bun.serve({ port, fetch: (request) => answer(request) })
  mcpUrl = mcpAddress({ port: server.port! })!
  const auth = createAuth(db.postgres, {
    secret,
    mcpUrl,
    fetchClientMetadata: async (url) => {
      const document = DOCUMENTS[new Request(url).url]
      return document ? Response.json(document) : new Response(null, { status: 404 })
    },
  })
  const log = createLogger('test')
  const context: Context = {
    ...db,
    auth,
    settings: createSettings(db.postgres, await createSealer(secret)),
    log,
    selfCheck: createSelfCheck({ ...db, log }),
    allowSignUp: true,
    ingestEndpoint: () => '',
    mcpUrl,
  }
  const app = createApp(context)
  const mcp = createMcpEndpoint(context)!
  answer = (request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/mcp') return mcp(request)
    return pathname.startsWith('/.well-known/') ? auth.handler(request) : app.fetch(request)
  }
  return server
}

/** One person with a browser, remembering their own cookies. */
function person() {
  let cookie = ''
  const send = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(new URL(url, mcpUrl), {
      method,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const received = response.headers.getSetCookie().map((value) => value.split(';')[0]!)
    if (received.length > 0) cookie = received.join('; ')
    return response
  }
  const get = (url: string) => send('GET', url)
  /** Follows redirects inside of Vittas until a page opens. */
  const open = async (url: string | URL): Promise<URL> => {
    const response = await get(String(url))
    const location = new URL(response.headers.get('location') ?? '', url)
    return location.pathname.startsWith('/api/') ? open(location) : location
  }
  const preview = async (request: string) =>
    (await (
      await get(`/api/assistant-requests?${new URLSearchParams({ request })}`)
    ).json()) as AssistantRequest
  return {
    get,
    open,
    preview,
    post: (url: string, body: unknown) => send('POST', url, body),
    patch: (url: string, body: unknown) => send('PATCH', url, body),
    remove: (url: string) => send('DELETE', url),
    signIn: (email: string) => send('POST', '/api/auth/sign-in/email', { email, password: PASSWORD }),
    /**
     * Presses a button on the page that asks for access. Returns where the browser goes next.
     * Allows what the page has chosen, or `chosen`. Null refuses.
     */
    answer: async (request: string, chosen?: string[] | null) => {
      const organizations = chosen === undefined ? (await preview(request)).organizations : chosen
      const response = await send('POST', '/api/assistant-requests', { request, organizations })
      return new URL(((await response.json()) as { url: string }).url)
    },
    assistants: async () => (await (await get('/api/assistants')).json()) as Assistants,
  }
}

type AssistantOptions = { metadata?: Partial<OAuthClientMetadata>; clientMetadataUrl?: string }

/** One AI assistant, remembering what it was given. */
function assistant({ metadata, clientMetadataUrl }: AssistantOptions = {}) {
  let registered: OAuthClientInformationFull | undefined
  let tokens: OAuthTokens | undefined
  let verifier = ''
  let sentTo: URL | undefined
  let discovery: OAuthDiscoveryState | undefined
  const redirectUrl = metadata?.redirect_uris?.[0] ?? CALLBACK
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadataUrl,
    clientMetadata: { client_name: 'Test assistant', redirect_uris: [redirectUrl], ...metadata },
    clientInformation: () => registered,
    saveClientInformation: (information) => {
      registered = information as OAuthClientInformationFull
    },
    tokens: () => tokens,
    saveTokens: (received) => {
      tokens = received
    },
    redirectToAuthorization: (url) => {
      sentTo = url
    },
    saveCodeVerifier: (value) => {
      verifier = value
    },
    codeVerifier: () => verifier,
    saveDiscoveryState: (state) => {
      discovery = state
    },
    discoveryState: () => discovery,
    invalidateCredentials: () => {
      tokens = undefined
    },
  }
  const transport = () => new StreamableHTTPClientTransport(new URL(mcpUrl), { authProvider: provider })
  const connect = async () => {
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(transport())
    return client
  }
  return {
    connect,
    tokens: () => tokens!,
    setTokens: (next: Partial<OAuthTokens>) => {
      tokens = { ...tokens!, ...next }
    },
    /** Tries to connect without access. Returns the address it sends the browser to. */
    askForAccess: async () => {
      sentTo = undefined
      const attempt = await connect().catch((error: unknown) => error)
      expect(attempt).toBeInstanceOf(UnauthorizedError)
      return sentTo!
    },
    finish: (callback: URL) => transport().finishAuth(callback.searchParams),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const client = await connect()
      const { content, isError } = await client.callTool({ name, arguments: args })
      const [part] = content
      if (part?.type !== 'text') throw new Error('The tool answered without text')
      return { isError: !!isError, answer: isError ? part.text : JSON.parse(part.text) }
    },
  }
}

const requestOf = (page: URL) => page.searchParams.get('request')!

async function allow(
  who: ReturnType<typeof person>,
  app: ReturnType<typeof assistant>,
  organizations?: string[],
) {
  const page = await who.open(await app.askForAccess())
  await app.finish(await who.answer(requestOf(page), organizations))
}

const tak = person()
const stranger = person()
const traceId = 'a'.repeat(32)
let issueId: string

beforeAll(async () => {
  db = await createTestDatabases()
  web = await start(TEST_SECRET)
  const account = { name: 'Tak', email: 'tak@example.com', password: PASSWORD }
  expect((await tak.post('/api/sign-up', account)).status).toBe(200)
  expect((await tak.post('/api/organizations', { name: 'Backend' })).status).toBe(200)

  const { project } = await createTestProject(db.postgres, 'Shop')
  const query = {
    layer: 'db',
    name: 'SELECT',
    attributes: { 'db.query.text': 'SELECT * FROM products' },
  } as const
  const request = requestSpan({
    traceId,
    durationMs: 90,
    failed: true,
    exceptions: [exceptionIn('getOrders')],
  })
  const { requests } = await storeTrace(db.clickhouse, project.id, [
    request,
    ...[1, 2, 3].map((i) =>
      requestSpan({
        ...query,
        traceId,
        parentSpanId: request.spanId,
        startMs: request.startMs + i * 10,
        kind: 'client',
      }),
    ),
  ])
  await storeLogs(db.clickhouse, project.id, [
    logLine({ level: 'error', message: 'Could not read the orders', traceId, spanId: request.spanId }),
    logLine({ message: 'Server started' }),
  ])
  const counted = { timeMs: request.startMs, value: 1, traceId, spanId: request.spanId }
  await storeMetrics(db.clickhouse, project.id, [
    metricPoint({ value: 200_000_000 }),
    metricPoint({ metric: 'reads', unit: '', kind: 'counter', value: 1, exemplars: [counted] }),
  ])
  const issue = await storeErrorIssue(db.postgres, {
    projectId: project.id,
    fingerprint: requests[0]!.fingerprint!,
    title: 'TypeError in getOrders',
  })
  issueId = issue.id
})
afterAll(async () => {
  await web.stop(true)
  await db.drop()
})

test('an assistant without access learns where to ask for it', async () => {
  const response = await fetch(mcpUrl, { method: 'POST' })
  expect(response.status).toBe(401)
  const challenge = response.headers.get('www-authenticate')!
  expect(challenge).toContain('scope="read"')
  const [, metadata] = /resource_metadata="([^"]+)"/.exec(challenge)!
  const { origin } = new URL(mcpUrl)
  expect(await (await fetch(metadata!)).json()).toMatchObject({
    resource: mcpUrl,
    authorization_servers: [origin],
    scopes_supported: ['read'],
  })
  expect(await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json()).toMatchObject({
    issuer: origin,
    registration_endpoint: `${origin}/api/auth/oauth2/register`,
    client_id_metadata_document_supported: true,
    token_endpoint_auth_methods_supported: expect.arrayContaining(['none']),
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ['read', 'offline_access'],
  })
})

test('after signing in and allowing it, the user sees the assistant in the list and it finds the cause of an issue', async () => {
  const app = assistant()
  const visitor = person()
  const login = await visitor.open(await app.askForAccess())
  expect(login.pathname).toBe('/login')
  await visitor.signIn('tak@example.com')
  const page = new URL(login.searchParams.get('next')!, mcpUrl)
  expect(page.pathname).toBe('/assistants/allow')
  expect(await visitor.preview(requestOf(page))).toEqual({
    name: 'Test assistant',
    website: null,
    returnsTo: 'assistant.example',
    organizations: [expect.any(String)],
  })
  await app.finish(await visitor.answer(requestOf(page)))
  expect(await visitor.assistants()).toMatchObject({
    address: mcpUrl,
    connected: [{ name: 'Test assistant', website: null }],
  })

  const { tools } = await (await app.connect()).listTools()
  expect(tools.every(({ annotations }) => annotations?.readOnlyHint)).toBe(true)
  expect((await app.call('list_projects')).answer).toMatchObject({
    projects: [{ project: 'shop', organization: 'Backend', services: [{ id: 'shop' }] }],
  })
  const project = 'shop'
  expect((await app.call('get_overview', { project })).answer).toMatchObject({
    stats: { count: 1, errorRate: 1 },
  })
  const range = '2026-01-01T00:00Z/2026-01-02T00:00Z'
  expect((await app.call('get_overview', { project, range })).answer).toMatchObject({ stats: { count: 0 } })
  expect((await app.call('list_issues', { project })).answer).toMatchObject({
    total: 1,
    inBackground: 0,
    issues: [
      {
        id: issueId,
        title: 'TypeError in getOrders',
        impact: 'failed',
        lastSeen: expect.stringMatching(/^\d{4}-.+Z$/),
      },
    ],
  })
  expect((await app.call('list_issues', { project, status: 'background' })).answer).toMatchObject({
    total: 0,
  })
  expect((await app.call('get_issue', { project, issue: issueId })).answer).toMatchObject({
    error: { stack: [{ fn: 'getOrders' }], requests: [{ id: traceId }] },
    url: `${new URL(mcpUrl).origin}/issues/${issueId}?project=shop`,
  })
  expect((await app.call('get_trace', { project, trace: traceId })).answer).toMatchObject({
    request: { method: 'GET', path: '/orders' },
    steps: [
      { depth: 0, layer: 'request', failed: true, error: { message: 'boom' } },
      { depth: 1, layer: 'db', times: 3, attributes: { 'db.query.text': 'SELECT * FROM products' } },
    ],
    omittedSteps: 0,
    logs: { total: 1, lines: [{ message: 'Could not read the orders' }] },
    measured: [{ name: 'reads', value: 1 }],
    processes: [{ service: 'shop', readings: [{ name: 'process.memory.usage', value: 200_000_000 }] }],
  })
  expect((await app.call('search_logs', { project, level: 'warn' })).answer).toMatchObject({
    total: 1,
    lines: [{ traceId, ts: expect.stringMatching(/^\d{4}-.+Z$/) }],
  })
  expect((await app.call('search_logs', { project, q: 'server' })).answer).toMatchObject({ total: 1 })
  expect((await app.call('search_logs', { project, q: traceId })).answer).toMatchObject({ total: 1 })
  const { answer: list } = await app.call('list_metrics', { project })
  expect(list).toMatchObject({
    total: 2,
    metrics: [
      { kind: 'gauge', unit: 'By', value: 200_000_000 },
      { kind: 'counter', name: 'reads' },
    ],
  })
  const metric = list.metrics[0].name
  expect((await app.call('get_metric', { project, metric })).answer).toMatchObject({
    from: expect.stringMatching(/^\d{4}-.+Z$/),
    lines: [{ value: 200_000_000 }],
  })
  expect((await app.call('get_metric', { project, metric: 'reads' })).answer).toMatchObject({
    examples: [{ value: 1, request: { id: traceId, path: '/orders' } }],
  })
  const { answer: routes } = await app.call('list_routes', { project })
  const [{ id: route }] = routes.routes
  expect((await app.call('get_route', { project, route })).answer).toMatchObject({
    failed: [{ id: traceId }],
  })
  expect((await app.call('search_requests', { project, status: 'error' })).answer).toMatchObject({ total: 1 })
  expect((await app.call('list_deploys', { project })).answer).toEqual({ total: 0, deploys: [] })
})

test('an assistant reads what its user can read and nothing else', async () => {
  const { id } = (await (await tak.post('/api/organizations', { name: 'Side project' })).json()) as {
    id: string
  }
  const invitation = { email: 'nok@example.com', role: 'member' }
  const invited = await tak.post(`/api/organizations/${id}/invitations`, invitation)
  const { token } = (await invited.json()) as { token: string }
  await stranger.post(`/api/invitations/${token}/accept`, { name: 'Nok', password: PASSWORD })

  const app = assistant()
  await allow(stranger, app)
  expect(await app.call('list_projects')).toEqual({ isError: false, answer: { projects: [] } })
  for (const project of ['shop', 'nope'])
    expect(await app.call('get_issue', { project, issue: issueId })).toEqual({
      isError: true,
      answer: expect.stringContaining('list_projects'),
    })
})

test('an assistant that knows a project by a slug from before still finds it', async () => {
  const app = assistant()
  await allow(tak, app)
  const { id, name } = (await db.postgres.query.project.findFirst({ where: { slug: 'shop' } }))!
  await renameProject(db.postgres, id, { name, slug: 'store' })
  expect((await app.call('list_projects')).answer).toMatchObject({ projects: [{ project: 'store' }] })
  for (const project of ['shop', 'store'])
    expect(await app.call('get_issue', { project, issue: issueId })).toMatchObject({ isError: false })
  await renameProject(db.postgres, id, { name, slug: 'shop' })
})

/** A new organization of the user with one project of the same name */
async function organizationOf(email: string, name: string) {
  const { id: ownerId } = (await db.postgres.query.user.findFirst({ where: { email } }))!
  const { id: organizationId } = await createOrganization(db.postgres, { name, ownerId })
  await createProject(db.postgres, { organizationId, name })
  return { organizationId, userId: ownerId }
}

test('an assistant reads all the organizations its user chose, and others as soon as the user changes that', async () => {
  const { organizationId: north } = await organizationOf('tak@example.com', 'North')
  const { organizationId: south } = await organizationOf('tak@example.com', 'South')
  const { organizationId: foreign } = await organizationOf('nok@example.com', 'Foreign')
  const app = assistant({ metadata: { client_name: 'Chooser' } })
  const projects = async () =>
    (await app.call('list_projects')).answer.projects.map(({ project }: { project: string }) => project)

  const asked = await app.askForAccess()
  await app.finish(await tak.answer(requestOf(await tak.open(asked)), [north, south]))
  expect(await projects()).toEqual(['north', 'south'])
  expect((await app.call('get_overview', { project: 'shop' })).isError).toBe(true)

  const chooser = async () => (await tak.assistants()).connected.find(({ name }) => name === 'Chooser')!
  const { id } = await chooser()
  const change = (organizations: string[], who = tak) => who.patch(`/api/assistants/${id}`, { organizations })
  expect((await change([south])).status).toBe(204)
  expect((await chooser()).organizations).toEqual([south])
  expect(await projects()).toEqual(['south'])
  expect((await app.call('get_overview', { project: 'north' })).isError).toBe(true)

  await stranger.signIn('nok@example.com')
  expect((await change([foreign], stranger)).status).toBe(404)
  expect((await change([south, foreign])).status).toBe(404)
  expect((await change([])).status).toBe(422)
  expect(await projects()).toEqual(['south'])

  asked.searchParams.set('prompt', 'consent')
  expect((await tak.preview(requestOf(await tak.open(asked)))).organizations).toEqual([south])
})

test('who leaves an organization takes it away from their assistants, also after joining again', async () => {
  const membership = await organizationOf('tak@example.com', 'West')
  const { organizationId } = membership
  const app = assistant()
  await allow(tak, app, [organizationId])
  expect((await app.call('list_projects')).answer).toMatchObject({
    projects: [{ project: 'west', organization: 'West' }],
  })

  const { organizationMember } = schema
  await db.postgres.delete(organizationMember).where(eq(organizationMember.organizationId, organizationId))
  await db.postgres.insert(organizationMember).values({ ...membership, role: 'member' })
  expect(await app.call('list_projects')).toEqual({ isError: false, answer: { projects: [] } })
})

test.each([
  ['mcp-oauth-client-metadata', 'https://claude.ai/api/mcp/auth_callback', 'Claude', 'claude.ai'],
  ['claude-code-client-metadata', 'http://localhost:53817/callback', 'Claude Code', null],
])(
  'an assistant that describes itself on its own website is confirmed by it, like %s',
  async (file, callback, name, returnsTo) => {
    const app = assistant({
      clientMetadataUrl: `https://claude.ai/oauth/${file}`,
      metadata: { redirect_uris: [callback] },
    })
    const page = await tak.open(await app.askForAccess())
    expect(await tak.preview(requestOf(page))).toMatchObject({
      name,
      website: 'claude.ai',
      returnsTo,
    })
    await app.finish(await tak.answer(requestOf(page)))
    expect((await app.call('list_projects')).isError).toBe(false)
    expect(app.tokens().refresh_token).toBeString()
  },
)

test.each([
  ['Claude', ['https://claude.ai/api/mcp/auth_callback']],
  ['ChatGPT', ['https://chatgpt.com/connector_platform_oauth_redirect']],
  ['Gemini', ['https://oauth-redirect.googleusercontent.com/r/some-project']],
  ['Claude Code', ['http://localhost:53817/callback']],
  ['Cursor', ['cursor://anysphere.cursor-mcp/oauth/callback']],
  ['VS Code', ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect']],
])('%s can register itself with its own callback', async (client_name, redirect_uris) => {
  const app = assistant({ metadata: { client_name, redirect_uris, token_endpoint_auth_method: 'none' } })
  const page = await tak.open(await app.askForAccess())
  expect(page.pathname).toBe('/assistants/allow')
  const { returnsTo } = await tak.preview(requestOf(page))
  const isWebsite = redirect_uris[0]!.startsWith('https://')
  expect(returnsTo).toBe(isWebsite ? new URL(redirect_uris[0]!).hostname : null)
})

test('an assistant whose name cannot be saved hears so, as from any other route', async () => {
  const problems = spyOn(console, 'error')
  const refused = await fetch(new URL('/api/auth/oauth2/register', mcpUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Assis\0tant', redirect_uris: [CALLBACK] }),
  })
  expect(refused.status).toBe(422)
  expect(problems).not.toHaveBeenCalled()
  problems.mockRestore()
})

test('pressing Allow twice at once connects an assistant once', async () => {
  const idsOf = async () => (await tak.assistants()).connected.map(({ id }) => id)
  const before = await idsOf()
  for (let round = 0; round < 5; round++) {
    const page = await tak.open(await assistant().askForAccess())
    const answers = await Promise.all([1, 2, 3].map(() => tak.answer(requestOf(page))))
    expect(answers.map(({ searchParams }) => searchParams.has('code'))).toEqual([true, true, true])
    const [connected, ...others] = (await idsOf()).filter((id) => !before.includes(id))
    expect(others).toEqual([])
    await tak.remove(`/api/assistants/${connected}`)
  }
})

test('refusing gives no access, and a request that was edited cannot be answered', async () => {
  const app = assistant()
  const request = requestOf(await tak.open(await app.askForAccess()))
  const back = await tak.answer(request, null)
  expect(back.searchParams.get('error')).toBe('access_denied')
  expect(back.searchParams.has('code')).toBe(false)

  const edited = request.replace('assistant.example', 'attacker.example')
  const query = new URLSearchParams({ request: edited })
  expect((await tak.get(`/api/assistant-requests?${query}`)).status).toBe(410)
  expect((await tak.post('/api/assistant-requests', { request: edited, organizations: null })).status).toBe(
    410,
  )
})

test('an assistant can make the user sign in again, and then it works', async () => {
  const app = assistant()
  const url = await app.askForAccess()
  url.searchParams.set('prompt', 'login')
  const login = await tak.open(url)
  expect([login.pathname, login.searchParams.get('again')]).toEqual(['/login', 'true'])
  await tak.signIn('tak@example.com')
  const page = new URL(login.searchParams.get('next')!, mcpUrl)
  await app.finish(await tak.answer(requestOf(page)))
  expect((await app.call('list_projects')).isError).toBe(false)
})

test('an expired token is replaced after the user signed out, and after the secret of the system changed', async () => {
  const app = assistant()
  await allow(tak, app)
  await tak.post('/api/auth/sign-out', {})
  const first = app.tokens()
  app.setTokens({ access_token: 'expired' })
  expect((await app.call('list_projects')).isError).toBe(false)
  expect(app.tokens().refresh_token).not.toBe(first.refresh_token)

  const { port } = web
  await web.stop(true)
  web = await start('another-secret-of-at-least-32-characters', port)
  expect((await app.call('list_projects')).isError).toBe(false)
  await tak.signIn('tak@example.com')
})

test('disconnecting stops an assistant right away, and only its own user can do it', async () => {
  const app = assistant({ metadata: { client_name: 'Old laptop' } })
  await allow(tak, app)
  expect((await app.call('list_projects')).isError).toBe(false)
  const { id } = (await tak.assistants()).connected.find(({ name }) => name === 'Old laptop')!

  await stranger.signIn('nok@example.com')
  expect((await stranger.remove(`/api/assistants/${id}`)).status).toBe(404)
  expect((await app.call('list_projects')).isError).toBe(false)

  expect((await tak.remove(`/api/assistants/${id}`)).status).toBe(204)
  expect((await tak.assistants()).connected.map(({ name }) => name)).not.toContain('Old laptop')
  const { clientId } = (await db.postgres.query.oauthClient.findFirst({ where: { name: 'Old laptop' } }))!
  const left = await db.postgres.$count(
    schema.oauthRefreshToken,
    eq(schema.oauthRefreshToken.clientId, clientId),
  )
  expect(left).toBe(0)
  await app.askForAccess()
})
