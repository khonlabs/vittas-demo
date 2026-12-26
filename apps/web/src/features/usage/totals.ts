import { UsageKindSchema, type Used, type UsedByKind } from '@vitthas/contracts'

export const KINDS = UsageKindSchema.options

export const addUp = (parts: Used[]): Used => ({
  records: parts.reduce((sum, { records }) => sum + records, 0),
  bytes: parts.reduce((sum, { bytes }) => sum + bytes, 0),
})

export const totalOf = (kinds: UsedByKind) => addUp(Object.values(kinds))

export const mergeKinds = (all: UsedByKind[]) =>
  Object.fromEntries(KINDS.map((kind) => [kind, addUp(all.map((kinds) => kinds[kind]))])) as UsedByKind

export const shareOf = (part: number, whole: number) => (whole > 0 ? part / whole : 0)
