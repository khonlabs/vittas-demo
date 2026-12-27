import { expect, test } from 'bun:test'
import { AlertInputSchema } from '@vitthas/contracts'
import { ALERT_TEMPLATES, unusedTemplates } from './templates'

const namesFor = (...rules: Parameters<typeof unusedTemplates>[0]) =>
  unusedTemplates(rules).map(({ rule }) => rule.name)

test.each(ALERT_TEMPLATES)('$rule.name only needs a destination to become a rule', ({ rule }) => {
  const input = { ...rule, routeId: null, allProjects: true, destinations: [crypto.randomUUID()] }
  expect(AlertInputSchema.safeParse(input).error).toBeUndefined()
})

test('a project without rules is offered every template', () => {
  expect(namesFor()).toEqual(ALERT_TEMPLATES.map(({ rule }) => rule.name))
})

test('a template is no longer offered once a rule watches the same thing on every route', () => {
  expect(namesFor({ metric: 'newError', routeId: null }, { metric: 'errorRate', routeId: null })).toEqual([
    'Requests are slow',
    'App is down',
  ])
})

test('a rule for one route leaves the other routes unwatched, so the template stays', () => {
  expect(namesFor({ metric: 'p95', routeId: 'orders' })).toContain('Requests are slow')
})
