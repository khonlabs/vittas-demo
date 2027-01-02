import type { Context } from '../context'
import { issuesOfErrors } from '../queries/issues'
import { openTracesAmong } from '../queries/requests'

/** What apps write themselves, under any name */
const FROM_APPS = 'attributes'

type Change = (key: string, value: string) => Record<string, string>

/** The same answer with every text field replaced by what `change` makes of it */
function changed(value: unknown, change: Change): unknown {
  if (Array.isArray(value)) return value.map((item) => changed(item, change))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, field]) => {
      if (typeof field === 'string') return Object.entries(change(key, field))
      return [[key, key === FROM_APPS ? field : changed(field, change)]]
    }),
  )
}

/**
 * Leaves only ids that a tool opens, because an assistant tries every id it sees.
 * The fingerprint of an error becomes its `issue`. A trace without a request, such as of a connection at
 * startup, has nothing to open, and neither has a single step.
 */
export async function withOpenIds(
  { clickhouse, postgres }: Pick<Context, 'clickhouse' | 'postgres'>,
  projectId: string,
  answer: object,
): Promise<object> {
  const fingerprints = new Set<string>()
  const traceIds = new Set<string>()
  changed(answer, (key, value) => {
    if (key === 'fingerprint') fingerprints.add(value)
    if (key === 'traceId') traceIds.add(value)
    return {}
  })
  const [issueOf, openTraces] = await Promise.all([
    issuesOfErrors(postgres, projectId, [...fingerprints]),
    openTracesAmong(clickhouse, projectId, [...traceIds]),
  ])
  return changed(answer, (key, value): Record<string, string> => {
    if (key === 'fingerprint') {
      const issue = issueOf.get(value)
      return issue ? { issue } : {}
    }
    const opensNothing =
      key === 'spanId' || (key === 'routeId' && !value) || (key === 'traceId' && !openTraces.has(value))
    return opensNothing ? {} : { [key]: value }
  }) as object
}
