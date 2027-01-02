import { expect, test } from 'bun:test'
import { HeldBytes } from './held-bytes'

/** Every project sends as fast as it can, in requests of 1 byte, until nobody gets in anymore */
function fill(held: HeldBytes, ...projects: string[]) {
  for (let sent = true; sent;) {
    sent = false
    for (const project of projects)
      if (held.hasRoom(project, 1)) {
        held.add(project, 1)
        sent = true
      }
  }
}

test('one project alone gets nearly all of the ceiling, and the next one still gets in', () => {
  const held = new HeldBytes(1_000)
  fill(held, 'loud')
  expect(held.of('loud')).toBeGreaterThan(900)
  expect(held.hasRoom('quiet', 20)).toBe(true)
  fill(held, 'loud', 'quiet')
  expect(held.total).toBeLessThanOrEqual(1_000)
})

test('projects that all send too much end up with equal parts, whoever came first', () => {
  const held = new HeldBytes(1_000)
  fill(held, 'first')
  // The database takes what is held, a little from everyone who has something
  for (let round = 0; round < 200; round++) {
    for (const project of ['first', 'second', 'third']) held.add(project, -Math.min(20, held.of(project)))
    fill(held, 'first', 'second', 'third')
  }
  for (const project of ['first', 'second', 'third']) {
    expect(held.of(project)).toBeGreaterThan(280)
    expect(held.of(project)).toBeLessThan(360)
  }
})

test('what does not fit is refused, also when nothing else is held', () => {
  const held = new HeldBytes(1_000)
  expect(held.hasRoom('a', 900)).toBe(true)
  expect(held.hasRoom('a', 1_000)).toBe(false)
})
