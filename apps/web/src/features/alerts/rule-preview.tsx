import { useQuery } from '@tanstack/react-query'
import { type AlertCondition, AlertConditionSchema, type AlertPreview } from '@vittas/contracts'
import { Stale } from '~/components/states'
import { useDebounced } from '~/hooks/use-debounced'
import { count } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useProject, useScope } from '~/lib/scope'
import { RuleChart } from './rule-chart'

const ISSUES_NAMED = 3

/** What the rule would have done, in the words for its kind of rule */
function summaryOf({ condition, issues, incidents }: AlertPreview, when: string) {
  if (condition.metric === 'newIssue')
    return issues.length > 0
      ? `This rule would have told you about ${count(issues.length, 'new issue')} ${when}`
      : `This rule would have been silent ${when}`
  const times = incidents.length
  return times > 0
    ? `This rule would have alerted ${times === 1 ? 'once' : `${times} times`} ${when}`
    : `This rule would not have alerted ${when}`
}

/** The chart shows a value above the limit, so people would wonder why it is not an alert */
const wasUnsure = ({ condition, incidents, series }: AlertPreview) =>
  'threshold' in condition &&
  incidents.length === 0 &&
  series.some(({ value }) => value !== null && value > condition.threshold)

type RulePreviewProps = { condition: AlertCondition; allProjects: boolean }

/** Runs the rule on real past data while it is being edited, so people see how often it would alert before saving. */
export function RulePreview({ condition, allProjects }: RulePreviewProps) {
  const { project } = useScope()
  const { name } = useProject()
  const checked = AlertConditionSchema.safeParse(useDebounced(condition)).data
  const { data, error, isPlaceholderData } = useQuery({
    ...queries.alertPreview(project, checked),
    throwOnError: false,
  })
  const when = `${allProjects ? `in ${name} ` : ''}in the last 24 hours`
  return (
    <div className="bg-muted p-4 [--surface:var(--muted)]">
      <p aria-live="polite" className="font-semibold">
        {!checked
          ? `${condition.metric === 'newIssue' ? 'Choose a kind of issue' : 'Enter a limit'} to see how it would have done`
          : error
            ? "Can't check past data right now, but you can still save the rule"
            : data
              ? summaryOf(data, when)
              : 'Checking the last 24 hours'}
      </p>
      <div className="mt-2 min-h-[116px]">
        {checked && data && (
          <Stale active={isPlaceholderData}>
            <RuleChart condition={data.condition} series={data.series} />
            {wasUnsure(data) && (
              <p className="mt-2 text-xs text-muted-foreground">
                It was above the limit for a while, but with too few requests to be sure.
              </p>
            )}
            {data.issues.length > 0 && <IssueNames issues={data.issues} />}
          </Stale>
        )}
      </div>
    </div>
  )
}

function IssueNames({ issues }: Pick<AlertPreview, 'issues'>) {
  const rest = issues.length - ISSUES_NAMED
  return (
    <ul className="mt-2 text-xs text-muted-foreground">
      {issues.slice(0, ISSUES_NAMED).map(({ id, title }) => (
        <li key={id} className="truncate">
          {title}
        </li>
      ))}
      {rest > 0 && <li>and {rest} more</li>}
    </ul>
  )
}
