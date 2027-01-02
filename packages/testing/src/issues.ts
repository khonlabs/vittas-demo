import { GROUPING_METHOD } from '@vittas/core'
import { type Database, schema } from '@vittas/postgres'

type Issue = typeof schema.issue.$inferInsert
type SavedError = Pick<Issue, 'projectId' | 'fingerprint'> &
  Partial<Issue> & {
    /** More fingerprints that lead to the same issue */
    others?: string[]
  }

/** An issue about an error, as the worker would have saved it */
export async function storeErrorIssue(postgres: Database, { others = [], ...values }: SavedError) {
  const now = new Date()
  const [issue] = await postgres
    .insert(schema.issue)
    .values({
      kind: 'error',
      title: 'TypeError',
      service: 'shop',
      environment: 'production',
      impact: 'failed',
      evidence: [],
      firstSeenAt: now,
      lastSeenAt: now,
      ...values,
    })
    .returning()
  await postgres.insert(schema.errorFingerprint).values(
    [values.fingerprint, ...others].map((fingerprint) => ({
      projectId: values.projectId,
      fingerprint,
      issueId: issue!.id,
      method: GROUPING_METHOD,
    })),
  )
  return issue!
}
