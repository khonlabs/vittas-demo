import { expect, test } from 'bun:test'
import { routeOf } from './route'
import type { Span } from './span'

const entry = (attributes: Record<string, string>) =>
  ({ service: 'api', name: 'GET', layer: 'request', attributes }) as Span

test('uses http.route from the framework first', () =>
  expect(
    routeOf(entry({ 'http.request.method': 'get', 'http.route': '/users/:id', 'url.path': '/users/7' })),
  ).toMatchObject({
    method: 'GET',
    path: '/users/:id',
  }))

test.each([
  ['/users/42/orders', '/users/:id/orders'],
  ['/files/0197b1a0-0000-7000-8000-000000000001?x=1', '/files/:id'],
  ['/products/thai-silk-scarf', '/products/thai-silk-scarf'],
  ['/', '/'],
])('without http.route it guesses from the URL %s', (url, path) =>
  expect(routeOf(entry({ 'http.request.method': 'GET', 'url.path': url })).path).toBe(path),
)

test('a path that is far too long is cut, without leaving half of an emoji', () => {
  const { path } = routeOf(
    entry({ 'http.request.method': 'GET', 'url.path': `/${'x'.repeat(254)}🔥/orders` }),
  )
  expect(path).toBe(`/${'x'.repeat(254)}\ufffd`)
})

test('addresses that the app does not have share one route, however many of them a scanner tries', () => {
  const answered = (status: string, path: string, more = {}) =>
    routeOf(
      entry({
        'http.request.method': 'GET',
        'http.response.status_code': status,
        'url.path': path,
        ...more,
      }),
    )
  const unknown = answered('404', '/wp-login.php')
  expect(unknown).toMatchObject({ method: 'GET', path: '(no route)' })
  expect(answered('404', '/.env').id).toBe(unknown.id)
  expect(answered('405', '/orders').id).toBe(unknown.id)
  // The framework could not read this one, and did not get as far as a route
  expect(answered('400', '/orders/%ZZ').id).toBe(unknown.id)
  expect(answered('400', '/orders/%ZZ', { 'http.route': '/orders/:id' }).path).toBe('/orders/:id')
  expect(answered('400', '/orders').path).toBe('/orders')
  // An order that does not exist is an answer of the app
  expect(answered('404', '/orders/7', { 'http.route': '/orders/:id' }).path).toBe('/orders/:id')
})

test.each([
  ['401', '(no route)'],
  ['302', '(no route)'],
  ['501', '(no route)'],
  // The caller left before there was an answer
  ['', '(no route)'],
  ['200', '/wp-login.php'],
  ['304', '/wp-login.php'],
  ['500', '/wp-login.php'],
])('an address that no route of an app with our SDK has, answered with %j, is in %s', (status, path) => {
  const attributes = {
    'http.request.method': 'GET',
    'http.response.status_code': status,
    'url.path': '/wp-login.php',
  }
  expect(routeOf(entry({ ...attributes, 'fw.name': 'koa' })).path).toBe(path)
  // Others may not send the route that they know
  expect(routeOf(entry(attributes)).path).toBe('/wp-login.php')
})

test('the route of a GraphQL request is its operation, because every one of them has the same URL', () =>
  expect(
    routeOf(
      entry({
        'http.request.method': 'POST',
        'http.route': '/graphql',
        'graphql.operation.name': 'Feed',
        'graphql.operation.type': 'query',
      }),
    ),
  ).toMatchObject({ method: 'QUERY', path: 'Feed' }))
