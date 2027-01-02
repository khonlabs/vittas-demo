import { type ErrorImpact, ErrorImpactSchema, type Issue } from '@vittas/contracts'

const harmOf = (impact: ErrorImpact) => ErrorImpactSchema.options.indexOf(impact)

export const worstImpact = (impacts: ErrorImpact[]) =>
  impacts.reduce((worst, impact) => (harmOf(impact) > harmOf(worst) ? impact : worst))

/** What is known counts more than what isn't, and nothing known is unknown */
export const worstKnownImpact = (impacts: ErrorImpact[]) => {
  const known = impacts.filter((impact) => impact !== 'unknown')
  return known.length > 0 ? worstImpact(known) : 'unknown'
}

/** Everything that the app was asked for went well, or it was asked for nothing */
export const HARMLESS = ['background', 'handled'] as const satisfies ErrorImpact[]

/** Null for an issue that is no error, which always did harm */
export const isHarmless = (impact: ErrorImpact | null) => HARMLESS.some((harmless) => harmless === impact)

const NOTES: Partial<Record<ErrorImpact, string>> = {
  handled: 'The app handled it, and no request failed because of it.',
  background: 'A library ran into it by itself, outside of any request, and the app went on.',
  unknown:
    'No request or job around it has arrived. It may still run, or there is none, such as for code in a timer.',
}

/** What people have to know before they judge an error by what it did. Nothing for one that did harm. */
export const impactNote = (impact: ErrorImpact) => NOTES[impact]

/** Requests fail because of this issue. With the other ones everything still works, but could be better. */
export const failsRequests = ({ kind, impact }: Pick<Issue, 'kind' | 'impact'>) =>
  kind === 'error_rate_regression' || (kind === 'error' && !isHarmless(impact))
