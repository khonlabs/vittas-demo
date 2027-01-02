import type { ErrorImpact } from '@vittas/contracts'

const NOTES: Partial<Record<ErrorImpact, string>> = {
  handled: 'The app handled it, and no request failed because of it.',
  background: 'A library ran into it by itself, outside of any request, and the app went on.',
}

/** Why nobody has to hurry because of an error. Nothing for one that did harm. */
export const harmlessNote = (impact: ErrorImpact) => NOTES[impact]
