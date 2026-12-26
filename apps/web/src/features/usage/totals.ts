import { UsageKindSchema, type UsedByKind } from '@vitthas/contracts'
import { addUp } from '@vitthas/core/usage'

export const KINDS = UsageKindSchema.options

export const totalOf = (kinds: UsedByKind) => addUp(Object.values(kinds))

export const mergeKinds = (all: UsedByKind[]) =>
  Object.fromEntries(KINDS.map((kind) => [kind, addUp(all.map((kinds) => kinds[kind]))])) as UsedByKind

export const shareOf = (part: number, whole: number) => (whole > 0 ? part / whole : 0)
