import { expect, test } from 'bun:test'
import { type AlertCondition, AlertInputSchema } from '@vittas/contracts'
import { watchAt, WATCHES } from './conditions'
import { ALERT_TEMPLATES, unusedTemplates } from './templates'

const EVERYWHERE = { environment: null, routeId: null }

const namesFor = (...conditions: AlertCondition[]) =>
  unusedTemplates(
    conditions.map((condition) => ({ condition })),
    'production',
  ).map(({ name }) => name)

test.each(ALERT_TEMPLATES)('$name only needs a destination to become a rule', ({ name, watch }) => {
  const input = {
    name,
    condition: watchAt(watch, EVERYWHERE),
    allProjects: true,
    destinations: [crypto.randomUUID()],
  }
  expect(AlertInputSchema.safeParse(input).error).toBeUndefined()
})

test('a project without rules is offered every template, and the first one needs no limit', () => {
  expect(namesFor()).toEqual(ALERT_TEMPLATES.map(({ name }) => name))
  expect(ALERT_TEMPLATES[0]).toMatchObject({ watch: { metric: 'newIssue' }, recommended: true })
})

test('a template is no longer offered once a rule watches the same thing on every route', () => {
  expect(
    namesFor(
      watchAt(WATCHES.newIssue, EVERYWHERE),
      watchAt(WATCHES.errorRate, EVERYWHERE),
      watchAt(WATCHES.down, EVERYWHERE),
    ),
  ).toEqual(['Requests are slow'])
})

test('a rule for one route leaves the other routes unwatched, so the template stays', () => {
  const orders = { environment: null, routeId: 'orders' }
  expect(namesFor(watchAt(WATCHES.p95, orders))).toContain('Requests are slow')
})

test('a rule for staging leaves production unwatched, so the template stays', () => {
  const on = (environment: string) => watchAt(WATCHES.p95, { environment, routeId: null })
  expect(namesFor(on('staging'))).toContain('Requests are slow')
  expect(namesFor(on('production'))).not.toContain('Requests are slow')
})
