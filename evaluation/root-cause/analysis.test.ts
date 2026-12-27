import { expect, test } from 'bun:test'
import { analyze } from './analysis'
import { TIME_LIMIT_MS, type Tool } from './plan'
import type { Answer, Session } from './session'

const MINUTE = 60_000

const answer = (tool: Tool, minutes: number, overrides: Partial<Answer> = {}): Answer => ({
  incident: 'slow-payments',
  tool,
  durationMs: minutes * MINUTE,
  timedOut: false,
  serviceCorrect: true,
  deployCorrect: true,
  cause: '',
  causeCorrect: true,
  ease: 4,
  confidence: 4,
  ...overrides,
})

const session = (participant: number, answers: Answer[]): Session => ({
  participant,
  startedAt: '2027-01-01T00:00:00.000Z',
  backendYears: 2,
  usedTracing: false,
  answers,
  preferred: 'vittas',
  comment: '',
})

test('compares each participant with themselves as a ratio', () => {
  const { timeRatio, participants } = analyze([
    session(1, [answer('log', 2), answer('log', 8), answer('vittas', 2), answer('vittas', 2)]),
    session(2, [answer('log', 12), answer('vittas', 6)]),
  ])
  expect(participants[0]!.typicalMs.log / MINUTE).toBeCloseTo(4)
  expect(timeRatio.mean).toBeCloseTo(0.5)
})

test('a quick wrong answer counts as the full time limit', () => {
  const { tools } = analyze([
    session(1, [answer('log', 5), answer('vittas', 1, { causeCorrect: false })]),
    session(2, [answer('log', 5), answer('vittas', 1, { deployCorrect: false })]),
  ])
  expect(tools.vittas).toMatchObject({ correct: 0, medianMs: TIME_LIMIT_MS })
  expect(tools.log).toMatchObject({ correct: 2, medianMs: 5 * MINUTE })
})
