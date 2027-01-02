import type { AlertRule } from '@vittas/contracts'

/** Counted like the number in the menu and on the overview: every address that is down is an alert of its own */
export const countFiring = (rules: Pick<AlertRule, 'firing' | 'incidents'>[]) =>
  rules.filter(({ firing }) => firing).flatMap(({ incidents }) => incidents.filter(({ end }) => end === null))
    .length
