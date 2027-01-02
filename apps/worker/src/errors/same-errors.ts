import { batchesOf, GROUPING_METHOD, joinedSets, learnedErrors } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { JobContext } from '../job'
import { readErrors, type Reading, withSameWords } from './read-errors'
import { type ErrorGroup, foundItsRoute, type KnownFingerprint } from './stored-errors'

const { errorFingerprint } = schema

/** An error can have any number of messages, but this many say what they have in common */
const COMPARED = 200
/** Each message is compared with every other, which takes too long for the many that an import can bring */
const COMPARED_AT_ONCE = 1_000

/** What was said at these places before, the latest first */
async function wordingsAt(postgres: Database, projectId: string, places: string[]) {
  const age = sql<number>`row_number() over (partition by ${errorFingerprint.place} order by ${errorFingerprint.createdAt} desc)`
  const ranked = postgres.$with('ranked').as(
    postgres
      .select({
        place: errorFingerprint.place,
        fingerprint: errorFingerprint.fingerprint,
        issueId: errorFingerprint.issueId,
        wording: errorFingerprint.wording,
        age: age.as('age'),
      })
      .from(errorFingerprint)
      .where(and(eq(errorFingerprint.projectId, projectId), inArray(errorFingerprint.place, places))),
  )
  return postgres
    .with(ranked)
    .select()
    .from(ranked)
    .where(sql`${ranked.age} <= ${COMPARED}`)
}

/** Goes through the errors of one place. Each round also gets the last ones of the round before, so what it learned goes on. */
const learnedAt = (errors: Parameters<typeof learnedErrors>[0]) =>
  batchesOf(errors, COMPARED_AT_ONCE).flatMap((round, i, rounds) =>
    learnedErrors([...(rounds[i - 1]?.slice(-COMPARED) ?? []), ...round]),
  )

/** Errors whose messages differ only in values, which one message alone can't tell */
async function learnedFrom(
  postgres: Database,
  projectId: string,
  readings: Reading[],
  issueOf: Map<string, string>,
) {
  const places = [...new Set(readings.flatMap(({ place }) => place ?? []))]
  if (places.length === 0) return []
  const known = await wordingsAt(postgres, projectId, places)
  const isKnown = new Set(known.map(({ fingerprint }) => fingerprint))
  const errors = [
    ...known,
    ...readings
      .filter(({ fingerprint }) => !isKnown.has(fingerprint))
      .map((reading) => ({ ...reading, issueId: issueOf.get(reading.fingerprint) ?? null })),
  ].flatMap(({ place, fingerprint, issueId, wording }) =>
    wording ? [{ place, fingerprint, issueId, ...wording }] : [],
  )
  return [...Map.groupBy(errors, ({ place }) => place).values()].flatMap(learnedAt)
}

/**
 * The same errors before and after .NET has moved a function into the one that calls it. When two of them would look
 * like a third one then, nobody knows which one it was.
 */
function inlinedPairs(readings: Reading[]) {
  const seen = new Set(readings.map(({ today }) => today))
  return [...Map.groupBy(readings, ({ onceInlined }) => onceInlined)].flatMap(([onceInlined, same]) => {
    const before = new Set(same.map(({ today }) => today))
    return onceInlined && seen.has(onceInlined) && before.size === 1 ? [[...before, onceInlined]] : []
  })
}

type Stored = { groups: ErrorGroup[]; known: KnownFingerprint[] }

/**
 * Finds out which fingerprints in a project are the same error. Returns all of them in sets, and what it has read of
 * those that are new or come from an older method.
 */
export async function findSameErrors(
  { postgres, clickhouse }: Pick<JobContext, 'postgres' | 'clickhouse'>,
  projectId: string,
  { groups, known }: Stored,
) {
  const sets = joinedSets<string>()
  for (const { fingerprint } of groups) sets.join([fingerprint])
  for (const same of Map.groupBy(known, ({ issue }) => issue.id).values())
    sets.join(same.map(({ fingerprint }) => fingerprint))

  const groupOf = new Map(groups.map((group) => [group.fingerprint, group]))
  const isRead = new Set(
    known
      .filter(({ fingerprint, method, issue }) => {
        const group = groupOf.get(fingerprint)
        // The route can be a part of the fingerprint, so now it is the same error as in requests that are short
        return method === GROUPING_METHOD && !(group && foundItsRoute(group, issue))
      })
      .map(({ fingerprint }) => fingerprint),
  )
  const unread = groups.filter(({ fingerprint }) => !isRead.has(fingerprint))
  const read = await readErrors(clickhouse, projectId, withSameWords(unread, groups))
  const readings = read.filter(({ fingerprint }) => !isRead.has(fingerprint))
  for (const { fingerprint, today } of readings) sets.join([fingerprint, today])
  for (const pair of inlinedPairs(read)) sets.join(pair)
  const issueOf = new Map(known.map(({ fingerprint, issue }) => [fingerprint, issue.id]))
  for (const same of await learnedFrom(postgres, projectId, readings, issueOf)) sets.join(same)
  return { sets: sets.all(), readings }
}
