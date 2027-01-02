import type { Grouping, StackFrame } from '@vittas/contracts'
import { shortHash } from './fingerprint'
import { joinedSets } from './joined-sets'
import type { Source } from './source'

/**
 * Where errors are compared with each other. Null when the line of the code says nothing: minified code has everything in
 * the first one, and the place of an error in Go is where it was returned, which many errors pass.
 */
export function placeToLearn(
  { service, environment }: Pick<Source, 'service' | 'environment'>,
  { type, message, place, route }: Grouping,
  line: StackFrame | undefined,
) {
  if (message === null || place.length === 0) return null
  if (!line || line.line <= 1 || line.file.endsWith('.go')) return null
  return shortHash([environment, service, type, ...place, route ?? ''])
}

/**
 * From this many messages on, the words that differ are taken for values. Before that, two messages that are almost the
 * same can just as well be two mistakes, such as `Missing name` and `Missing email`.
 */
const LEARNED_FROM = 5
/** Values are short. Longer parts that differ are more often what another system said, and each of those is a cause of its own. */
const MAX_WORDS = 2
/** How much of the longer message both have at their start and their end */
const MIN_EQUAL = 0.5

/** What an error said, and the line of the app that said it */
export type Wording = { message: string; version: string; line: number }

type Comparable = Wording & {
  fingerprint: string
  /** Null for an error that has no issue yet */
  issueId: string | null
}

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char)

/** How many words the part between two places has, counting the words that it begins or ends in the middle of */
function wordsBetween(text: string, from: number, to: number) {
  let start = from
  while (!isSpace(text[start - 1])) start--
  let end = to
  while (!isSpace(text[end])) end++
  return text.slice(start, end).split(/\s+/).filter(Boolean).length
}

/** The same sentence with another word or two in it, as in `Unknown time zone Mars/Olympus` */
function isAlike(a: string, b: string) {
  const shorter = Math.min(a.length, b.length)
  let start = 0
  while (start < shorter && a.charCodeAt(start) === b.charCodeAt(start)) start++
  let end = 0
  while (end < shorter - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++
  return (
    start + end >= Math.max(a.length, b.length) * MIN_EQUAL &&
    [a, b].every((text) => wordsBetween(text, start, text.length - end) <= MAX_WORDS)
  )
}

/** Follows who is like whom, so each message needs to be like one other and not like all of them */
function alikeIn(wordings: Comparable[]) {
  const left = new Set(wordings)
  return wordings.flatMap((first) => {
    if (!left.delete(first)) return []
    const same = [first]
    // Grows while it is read
    for (const { message } of same)
      for (const other of left) {
        if (!isAlike(message, other.message)) continue
        left.delete(other)
        same.push(other)
      }
    return [same]
  })
}

/**
 * Errors of one type at one place whose messages differ in a value that no pattern knows, such as a time zone or the
 * name of a product. They come from the same line of the same version, which two mistakes in one function do not.
 * Returns the fingerprints of each such error.
 */
export function learnedErrors(wordings: Comparable[]): string[][] {
  const sets = joinedSets<Comparable>()
  const withIssue = wordings.filter(({ issueId }) => issueId !== null)
  for (const same of Map.groupBy(withIssue, ({ issueId }) => issueId).values()) sets.join(same)
  for (const inLine of Map.groupBy(wordings, ({ version, line }) => `${line} ${version}`).values())
    for (const same of alikeIn(inLine)) sets.join(same)

  const learned = sets
    .all()
    .filter((same) => new Set(same.map(({ message }) => message)).size >= LEARNED_FROM)
  const isLearned = new Set(learned.flat())
  // Lines move from one version to the next, so the first message of a new version has none to compare with
  for (const newcomer of wordings) {
    if (newcomer.issueId !== null || isLearned.has(newcomer)) continue
    learned
      .find(
        (same) =>
          same.every(({ version }) => version !== newcomer.version) &&
          same.some(({ message }) => isAlike(newcomer.message, message)),
      )
      ?.push(newcomer)
  }
  return learned.map((same) => same.map(({ fingerprint }) => fingerprint))
}
