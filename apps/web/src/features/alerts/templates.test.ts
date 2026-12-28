import { expect, test } from 'bun:test'
import { AlertInputSchema } from '@vittas/contracts'
import { ALERT_TEMPLATES, unusedTemplates } from './templates'

const namesFor = (...rules: Parameters<typeof unusedTemplates>[0]) =>
  unusedTemplates(rules, ['staging', 'production']).map(({ rule }) => rule.name)

test.each(ALERT_TEMPLATES)('$rule.name only needs a destination to become a rule', ({ rule }) => {
  const input = {
    ...rule,
    allProjects: true,
    environment: null,
    routeId: null,
    destinations: [crypto.randomUUID()],
  }
  expect(AlertInputSchema.safeParse(input).error).toBeUndefined()
})

test('a project without rules is offered every template', () => {
  expect(namesFor()).toEqual(ALERT_TEMPLATES.map(({ rule }) => rule.name))
})

test('a template is no longer offered once a rule watches the same thing on every route', () => {
  const everywhere = { environment: null, routeId: null }
  expect(namesFor({ metric: 'newError', ...everywhere }, { metric: 'errorRate', ...everywhere })).toEqual([
    'Requests are slow',
    'App is down',
  ])
})

test('a rule for one route leaves the other routes unwatched, so the template stays', () => {
  expect(namesFor({ metric: 'p95', environment: null, routeId: 'orders' })).toContain('Requests are slow')
})

test('a rule for staging leaves production unwatched, so the template stays', () => {
  expect(namesFor({ metric: 'p95', environment: 'staging', routeId: null })).toContain('Requests are slow')
  expect(namesFor({ metric: 'p95', environment: 'production', routeId: null })).not.toContain(
    'Requests are slow',
  )
})
