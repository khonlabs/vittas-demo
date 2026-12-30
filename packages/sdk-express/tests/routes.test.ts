import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { launchTracedApp, type TracedApp } from '@vittas/testing/traced-app'

describe.each([
  ['bun', 'express', '/{*path}'],
  ['node', 'express', '/{*path}'],
  ['node', 'express-4', '*'],
] as const)('routes of an app on %s with %s', (runtime, library, everything) => {
  let app: TracedApp
  beforeAll(async () => {
    app = await launchTracedApp(`${import.meta.dir}/routes-app.ts`, { runtime, env: { EXPRESS: library } })
  })
  afterAll(async () => {
    await app[Symbol.asyncDispose]()
    expect(app.logs).not.toContain('[vittas]')
  })

  const requestOf = async (path: string, init?: RequestInit) => {
    const { status, spans } = await app.request(path, init)
    const request = spans.find((span) => span.kind === 'server')!
    return { status, spans, request, route: request.attributes['http.route'] }
  }

  test.concurrent.each([
    ['/orders/7', '/orders/:id'],
    // The app changes the address before it asks its routes
    ['/old/orders/7', '/orders/:id'],
    // The handler calls `next()` after it has answered
    ['/early/7', '/early/:id'],
    ['/lazy/7', '/lazy/:id'],
    ['/organizations/1/teams/1/list', '/organizations/:organization/teams/:team/list'],
    ['/organizations/teams/teams/1/list', '/organizations/:organization/teams/:team/list'],
    ['/admin/people/7', '/admin/people/:id'],
    ['/stream/7', '/stream/:name'],
    // It is no route, and the page that takes everything else did not answer either
    ['/graphql', undefined],
    ['/anything/else', everything],
  ])('%s has the route %s', async (path, route) => {
    const { status, ...found } = await requestOf(path)
    expect([status, found.route]).toEqual([200, route])
  })

  test.concurrent.each([
    ['/orders/7', '/orders/:id'],
    ['/old/orders/7', '/orders/:id'],
    ['/late/7', '/late/:id'],
    ['/organizations/1/teams/2/list', '/organizations/:organization/teams/:team/list'],
    ['/graphql', undefined],
  ])('a guard that rejects %s leaves it the route %s', async (path, route) => {
    for (const reject of ['answer', 'error']) {
      const { status, ...found } = await requestOf(path, { headers: { 'x-reject': reject } })
      expect([status, found.route]).toEqual([401, route])
    }
  })

  test.concurrent.each([
    ['/orders/tea', '/orders/:id'],
    ['/organizations/1/teams/green/list', '/organizations/:organization/teams/:team/list'],
  ])('what a browser asks before it uses %s has the route %s', async (path, route) => {
    const found = await requestOf(path, { method: 'OPTIONS', headers: { 'x-reject': 'answer' } })
    expect(found.route).toBe(route)
  })

  test.concurrent('a guard inside another app leaves the request its route', async () => {
    const { status, route } = await requestOf('/admin/secrets/7')
    expect([status, route]).toEqual([403, '/admin/secrets/:id'])
  })

  test.concurrent('a parameter that fails or cannot be read still belongs to its route', async () => {
    const [missing, unreadable] = await Promise.all([requestOf('/users/7'), requestOf('/orders/%E0%A4%A')])
    expect([missing.status, missing.route]).toEqual([404, '/users/:missing'])
    expect([unreadable.status, unreadable.route]).toEqual([400, '/orders/:id'])
  })

  test.concurrent('parameter callbacks of an app inside another are steps', async () => {
    const { spans } = await requestOf('/admin/people/7')
    expect(spans.find((span) => span.name === 'param id')?.attributes['fw.module']).toBe('/admin')
  })

  test.concurrent.each([
    ['/items/7', 'GET', 'getItem'],
    ['/items/7', 'POST', 'notAllowed'],
    ['/own-errors', 'GET', 'answer'],
  ])('%s %s is answered by the handler %s', async (path, method, name) => {
    const { spans } = await requestOf(path, { method })
    expect(spans.filter((span) => span.layer === 'handler').map((span) => span.name)).toEqual([name])
  })

  test.concurrent('an error that no function passed on is recorded at the request', async () => {
    const [failed, missing] = await Promise.all([requestOf('/request-next'), requestOf('/send-file')])
    expect(failed.request.exceptions.map((exception) => exception['exception.message'])).toEqual([
      'Given to request.next',
    ])
    expect([missing.status, missing.request.failed]).toEqual([404, false])
  })
})
