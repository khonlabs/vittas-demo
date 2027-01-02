import type { ClickHouse } from '@vittas/clickhouse'
import type { Grouping, StackFrame } from '@vittas/contracts'
import {
  type Failure,
  fingerprintOf,
  groupingOf,
  groupingOnceInlined,
  normalizeMessage,
  placeToLearn,
  routeLabel,
  type Wording,
} from '@vittas/core'
import { type ErrorGroup, latestStacks } from './stored-errors'

/** What the latest occurrence of an error says about it */
export type Reading = {
  /** The one that it arrived with */
  fingerprint: string
  /** What the method of today makes of it, which is another one after an update of Vittas that changed the method */
  today: string
  /** What it would be if .NET had moved its function into the one that calls it */
  onceInlined: string | null
  /** Where to compare it with others, and what it said there */
  place: string | null
  wording: Wording | null
}

function read({ fingerprint, latest_occurrence: latest }: ErrorGroup, stack: StackFrame[]): Reading {
  const { type, message, method, route } = latest
  const failure: Failure = { type, message, stack, route: route ? routeLabel({ method, path: route }) : null }
  const grouping = groupingOf(failure)
  const inlined = groupingOnceInlined(failure)
  const line = stack.find(({ inApp }) => inApp)
  const place = placeToLearn(latest, grouping, line)
  const idOf = (grouping: Grouping) => fingerprintOf(latest, grouping)
  return {
    fingerprint,
    today: idOf(grouping),
    onceInlined: inlined && idOf(inlined),
    place,
    wording: place ? { message: grouping.message!, version: latest.service_version, line: line!.line } : null,
  }
}

/** Without its data, which expires, an error can only be known by the fingerprint that it has */
const unreadable = ({ fingerprint }: ErrorGroup): Reading => ({
  fingerprint,
  today: fingerprint,
  onceInlined: null,
  place: null,
  wording: null,
})

export async function readErrors(clickhouse: ClickHouse, projectId: string, groups: ErrorGroup[]) {
  const stacks = await latestStacks(clickhouse, projectId, groups)
  return groups.map((group) => {
    const stack = stacks.get(group.fingerprint)
    return stack ? read(group, stack) : unreadable(group)
  })
}

const sourceOf = ({ latest_occurrence: { service, environment, type } }: ErrorGroup) =>
  [service, environment, type].join('\n')

/** The errors that say the same as one of these. Comparing their types first leaves few messages to read. */
export function withSameWords(groups: ErrorGroup[], all: ErrorGroup[]) {
  const wordsOf = (group: ErrorGroup) =>
    `${sourceOf(group)}\n${normalizeMessage(group.latest_occurrence.message)}`
  const sources = new Set(groups.map(sourceOf))
  const words = new Set(groups.map(wordsOf))
  return all.filter((group) => sources.has(sourceOf(group)) && words.has(wordsOf(group)))
}
