import { expect, setDefaultTimeout, test } from 'bun:test'
import { isAtLeast, OrganizationRoleSchema } from '@vittas/contracts'
import { createTestDatabases } from '@vittas/testing'
import { createTestApp, signUp } from './test-app'

/* Who may call which route. A new route has to be added here, so nobody forgets to decide it. */

setDefaultTimeout(60_000)

const ID = crypto.randomUUID()
const HOOK = { kind: 'webhook', name: 'Hook', target: 'http://127.0.0.1:1/' }
const CONDITION = { metric: 'p95', environment: null, routeId: null, threshold: 5, windowMinutes: 15 }
const RULE = { name: 'Slow', condition: CONDITION, allProjects: false, destinations: [ID] }
const SAMPLING = { keepErrors: true, slowMs: 500, baselinePercent: 100 }
const HEALTH_CHECKS = { paths: ['/health'] }
const RETENTION = { detailDays: 30, numberDays: 90, maxBytes: null }
const PASSWORD = 'correct-horse-battery'

/** Under the lowest role that may use it, with a body where a route needs one, since that is checked before the role */
const ROUTES: Record<string, Record<string, object | null>> = {
  anyone: {
    'GET /live': null,
    'GET /health': null,
    'GET /openapi': null,
    'GET /openapi/json': null,
    'GET /session': null,
    'POST /auth/sign-in/email': { email: 'operator@example.com', password: PASSWORD },
    'POST /sign-up': { name: 'New', email: 'new@example.com', password: PASSWORD },
    'GET /invitations/:token': null,
    'POST /invitations/:token/accept': { name: 'New', password: PASSWORD },
    'POST /password-resets': { email: 'nobody@example.com' },
    'GET /password-resets/:token': null,
    'POST /password-resets/:token': { password: PASSWORD },
    'GET /shared/:token': null,
    'GET /assistant-requests/sign-in': null,
    'GET /assistant-requests/consent': null,
    // Whoever knows the random ID of an import may go on with it
    'GET /imports/:import': null,
    'POST /imports/:import/finish': null,
    'DELETE /imports/:import': null,
  },
  user: {
    'POST /invitations/:token/join': null,
    'GET /status': null,
    'PATCH /account': { name: 'Someone', email: 'other@example.com', currentPassword: 'wrong' },
    'POST /account/password': { currentPassword: 'wrong', newPassword: PASSWORD },
    'GET /organizations': null,
    'POST /organizations': { name: 'Another' },
    'GET /projects': null,
    // Only the ones they started
    'GET /exports/:export': null,
    'GET /exports/:export/file': null,
    'GET /assistants': null,
    'PATCH /assistants/:assistant': { organizations: [ID] },
    'DELETE /assistants/:assistant': null,
    'GET /assistant-requests?request=a': null,
    'POST /assistant-requests': { request: 'a=b', organizations: null },
  },
  operator: {
    'POST /users/:user/password-reset': null,
    'GET /settings/email': null,
    'PUT /settings/email': { provider: 'resend', apiKey: 'key', from: 'vittas@example.com' },
    'POST /settings/email/test': {
      provider: 'custom',
      url: 'http://127.0.0.1:1/',
      headers: [],
      body: '{"to":"{{to}}"}',
      from: 'vittas@example.com',
    },
    'DELETE /settings/email': null,
    'GET /settings/storage': null,
    'PUT /settings/storage': RETENTION,
    'GET /exports/contents': null,
    'POST /exports': { password: PASSWORD, telemetry: false },
  },
  member: {
    'PATCH /organizations/:organization/membership': { alertEmails: true },
    'GET /organizations/:organization/members': null,
    'GET /organizations/:organization/summaries': null,
    'GET /organizations/:organization/usage': null,
    'GET /projects/:project/activity': null,
    'GET /projects/:project/usage': null,
    'GET /projects/:project/overview': null,
    'GET /projects/:project/service-map': null,
    'GET /projects/:project/situation': null,
    'GET /projects/:project/timeline': null,
    'GET /projects/:project/points': null,
    'GET /projects/:project/traffic': null,
    'GET /projects/:project/time-spent': null,
    'GET /projects/:project/breakdown?by=route&measure=count': null,
    'GET /projects/:project/requests': null,
    'GET /projects/:project/routes': null,
    'GET /projects/:project/routes/:route': null,
    'GET /projects/:project/route-names': null,
    'GET /projects/:project/route-names/:route': null,
    'GET /projects/:project/traces/:trace': null,
    'GET /projects/:project/traces/:trace/logs': null,
    'GET /projects/:project/traces/:trace/metrics': null,
    'GET /projects/:project/logs': null,
    'GET /projects/:project/log-volume': null,
    'GET /projects/:project/metrics': null,
    'GET /projects/:project/metrics/:metric': null,
    'GET /projects/:project/errors': null,
    'GET /projects/:project/errors/:fingerprint': null,
    'GET /projects/:project/deploys': null,
    'GET /projects/:project/deploys/compared': null,
    'GET /projects/:project/deploys/:deploy': null,
    'GET /projects/:project/issues': null,
    'GET /projects/:project/issues/:issue': null,
    'GET /projects/:project/issues/:issue/explanation': null,
    'GET /projects/:project/chats/:kind/:id': null,
    'GET /projects/:project/uptime': null,
    'GET /projects/:project/alerts': null,
    'GET /projects/:project/alerts/firing': null,
  },
  admin: {
    'PATCH /organizations/:organization': { name: 'Backend' },
    'PATCH /organizations/:organization/members/:member': { role: 'member' },
    // Members can only remove themselves
    'DELETE /organizations/:organization/members/:member': null,
    'GET /organizations/:organization/invitations': null,
    'POST /organizations/:organization/invitations': { email: 'invited@example.com', role: 'member' },
    'DELETE /organizations/:organization/invitations/:invitation': null,
    'POST /organizations/:organization/projects': { name: 'Second' },
    'POST /organizations/:organization/sample-project': null,
    'GET /organizations/:organization/ai': null,
    'PUT /organizations/:organization/ai': {
      provider: 'compatible',
      model: 'model',
      apiKey: '',
      baseUrl: 'http://127.0.0.1:1/v1',
    },
    'DELETE /organizations/:organization/ai': null,
    'GET /organizations/:organization/usage/limit': null,
    'PUT /organizations/:organization/usage/limit': { limitBytes: 1e9, percents: [80], destinations: [ID] },
    'DELETE /organizations/:organization/usage/limit': null,
    'GET /organizations/:organization/destinations': null,
    'POST /organizations/:organization/destinations': HOOK,
    'POST /organizations/:organization/destinations/test': HOOK,
    'POST /organizations/:organization/destinations/:destination/test': null,
    'PUT /organizations/:organization/destinations/:destination': HOOK,
    'DELETE /organizations/:organization/destinations/:destination': null,
    'GET /organizations/:organization/exports/contents': null,
    'POST /organizations/:organization/exports': { password: PASSWORD, telemetry: false },
    'GET /projects/:project/exports/contents': null,
    'POST /projects/:project/exports': { password: PASSWORD, telemetry: false },
    'GET /projects/:project/connection': null,
    'POST /projects/:project/api-keys': { name: 'Key' },
    'DELETE /projects/:project/api-keys/:key': null,
    'GET /projects/:project/health-checks': null,
    'PUT /projects/:project/health-checks': HEALTH_CHECKS,
    'POST /projects/:project/health-checks/preview': HEALTH_CHECKS,
    'GET /projects/:project/sampling': null,
    'PUT /projects/:project/sampling': SAMPLING,
    'POST /projects/:project/sampling/preview': SAMPLING,
    'PATCH /projects/:project/errors/:fingerprint': { status: 'open' },
    'PATCH /projects/:project/issues/:issue': { status: 'open' },
    'POST /projects/:project/issues/:issue/explanation': null,
    'POST /projects/:project/chats/:kind/:id': { question: 'Why?' },
    'DELETE /projects/:project/chats/:kind/:id': null,
    'GET /projects/:project/shares': null,
    'POST /projects/:project/shares': { kind: 'error', id: ID },
    'DELETE /projects/:project/shares/:share': null,
    'POST /projects/:project/uptime': { url: 'https://shop.example.com', intervalMinutes: 5 },
    'DELETE /projects/:project/uptime/:check': null,
    'POST /projects/:project/alerts': RULE,
    'POST /projects/:project/alerts/preview': CONDITION,
    'PUT /projects/:project/alerts/:alert': RULE,
    'PATCH /projects/:project/alerts/:alert': { enabled: true },
    'DELETE /projects/:project/alerts/:alert': null,
    'POST /projects/:project/move': { organizationId: ID },
    'PATCH /projects/:project': { name: 'Shop', slug: 'shop' },
    // The last one, because the others need the project
    'DELETE /projects/:project': null,
  },
  owner: {
    'DELETE /organizations/:organization': null,
  },
}
/** Files are sent in another way, and what is behind `/auth` has its own list */
const NOT_JSON = [
  '* /auth/*',
  'POST /imports',
  'POST /organizations/:organization/imports',
  'PUT /imports/:import/parts/:part',
]

/** What someone hears who may not, or nothing for who may */
function refusal(person: string, needed: string) {
  if (needed === 'anyone') return undefined
  if (person === 'nobody') return 401
  if (needed === 'user') return undefined
  if (needed === 'operator') return person === 'operator' ? undefined : 403
  const role = OrganizationRoleSchema.safeParse(person).data
  // Others don't learn that an organization or a project exists, not even the person who installed Vittas
  if (!role) return 404
  return isAtLeast(role, OrganizationRoleSchema.parse(needed)) ? undefined : 403
}

test('every route lets in who has the role for it, and nobody else', async () => {
  await using stack = new AsyncDisposableStack()
  const db = await createTestDatabases()
  stack.defer(db.drop)
  const app = createTestApp(db)
  const call = (cookie: string, method: string, path: string, body: object | null = null) =>
    app.fetch(
      new Request(`http://localhost/api${path}`, {
        method,
        headers: { 'content-type': 'application/json', cookie },
        body: body && JSON.stringify(body),
      }),
    )
  const join = async (name: string) => {
    const email = `${name}@example.com`
    return signUp(app, { name, email, password: PASSWORD, organization: name })
  }
  const people: Record<string, string> = { nobody: '' }
  for (const name of ['operator', 'outsider', 'member', 'admin', 'owner']) people[name] = await join(name)
  const [{ id: organization }] = await (await call(people.owner!, 'GET', '/organizations')).json()
  for (const role of ['member', 'admin']) {
    const invitation = { email: `${role}@example.com`, role }
    const invited = await call(
      people.owner!,
      'POST',
      `/organizations/${organization}/invitations`,
      invitation,
    )
    const { token } = await invited.json()
    await call(people[role]!, 'POST', `/invitations/${token}/join`)
  }
  await call(people.owner!, 'POST', `/organizations/${organization}/projects`, { name: 'Shop' })

  const wrong: string[] = []
  for (const [needed, routes] of Object.entries(ROUTES))
    for (const [route, body] of Object.entries(routes)) {
      const [method, pattern] = route.split(' ') as [string, string]
      const path = pattern
        .replace(':organization', organization)
        .replace(':project', 'shop')
        .replace(':kind', 'issue')
        .replace(/:\w+/, ID)
      for (const [person, cookie] of Object.entries(people)) {
        const { status } = await call(cookie, method, path, body)
        const expected = refusal(person, needed)
        const isRight = expected ? status === expected : ![401, 403].includes(status) && status < 500
        if (!isRight) wrong.push(`${route} as ${person}: ${status} instead of ${expected ?? 'letting in'}`)
      }
    }
  expect(wrong).toEqual([])

  const known = Object.values(ROUTES).flatMap((routes) =>
    Object.keys(routes).map((route) => route.split('?')[0]!),
  )
  const existing = app.routes.map(
    ({ method, path }) => `${method} ${path.replace('/api', '').replace(/\/$/, '')}`,
  )
  expect(existing.toSorted()).toEqual([...known, ...NOT_JSON].toSorted())
})
