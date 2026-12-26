import { useQuery } from '@tanstack/react-query'
import type { Issue } from '@vitthas/contracts'
import { SparkBars } from '~/components/charts/spark'
import { count } from '~/lib/format'
import { impactOf } from '~/lib/issue-impact'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'

type IssueImpactProps = {
  issue: Issue
  /** Also shows when an error happened, on screens with room for it. */
  trend?: boolean
}

/** How bad an issue is, so people can tell which one to open first. */
export function IssueImpact({ issue, trend }: IssueImpactProps) {
  const { project } = useScope()
  const { data: error } = useQuery({
    ...queries.errors(project),
    select: (groups) => groups.find(({ fingerprint }) => fingerprint === issue.fingerprint),
    enabled: issue.kind === 'error',
    throwOnError: false,
  })
  const impact = error ? { value: count(error.count, 'time'), note: 'in 24 hours' } : impactOf(issue)
  if (!impact) return null
  return (
    <div className="flex shrink-0 items-center gap-6">
      {trend && error && (
        <div className="max-lg:hidden">
          <SparkBars values={error.trend} label="Count per hour over the last 24 hours" />
        </div>
      )}
      <div className="text-right md:w-36 tabular-nums">
        <p className="font-semibold">{impact.value}</p>
        <p className="text-xs text-muted-foreground max-md:hidden">{impact.note}</p>
      </div>
    </div>
  )
}
