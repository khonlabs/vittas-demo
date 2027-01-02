import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from './client'
import { errorFingerprint, issue } from './schema'

/**
 * One error can have several fingerprints. Returns the one that stands for each of them, which is the one of its issue.
 * An error that the worker has not saved yet stands for itself.
 */
export async function fingerprintsOfIssues(postgres: Database, projectId: string, fingerprints: string[]) {
  const known = await postgres
    .select({ fingerprint: errorFingerprint.fingerprint, ofIssue: issue.fingerprint })
    .from(errorFingerprint)
    .innerJoin(issue, eq(issue.id, errorFingerprint.issueId))
    .where(
      and(eq(errorFingerprint.projectId, projectId), inArray(errorFingerprint.fingerprint, fingerprints)),
    )
  const ofIssue = new Map(known.map((row) => [row.fingerprint, row.ofIssue]))
  return (fingerprint: string) => ofIssue.get(fingerprint) ?? fingerprint
}
