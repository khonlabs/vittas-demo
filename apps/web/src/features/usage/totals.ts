import { type Usage, UsageKindSchema, type UsedByKind } from '@vitthas/contracts'
import { addUp } from '@vitthas/core/usage'

export const KINDS = UsageKindSchema.options

export const totalOf = (kinds: UsedByKind) => addUp(Object.values(kinds))

export const mergeKinds = (all: UsedByKind[]) =>
  Object.fromEntries(KINDS.map((kind) => [kind, addUp(all.map((kinds) => kinds[kind]))])) as UsedByKind

/** Everything that was stored in the month, by kind */
export const kindsOf = ({ days }: Usage) => mergeKinds(days.map(({ kinds }) => kinds))

/** Whether more can still be stored in the month */
export const isRunning = ({ month, months }: Usage) => month === months.at(-1)!.month

export const shareOf = (part: number, whole: number) => (whole > 0 ? part / whole : 0)
