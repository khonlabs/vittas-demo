import { type ErrorImpact, ErrorImpactSchema, type Issue } from '@vittas/contracts'

const harmOf = (impact: ErrorImpact) => ErrorImpactSchema.options.indexOf(impact)

export const worstImpact = (impacts: ErrorImpact[]) =>
  impacts.reduce((worst, impact) => (harmOf(impact) > harmOf(worst) ? impact : worst))

/** Everything that the app was asked for went well, or it was asked for nothing */
export const HARMLESS = ['background', 'handled'] as const satisfies ErrorImpact[]

/** Null for an issue that is no error, which always did harm */
export const isHarmless = (impact: ErrorImpact | null) => HARMLESS.some((harmless) => harmless === impact)

/** Requests fail because of this issue. With the other ones everything still works, but could be better. */
export const failsRequests = ({ kind, impact }: Pick<Issue, 'kind' | 'impact'>) =>
  kind === 'error_rate_regression' || (kind === 'error' && !isHarmless(impact))
