import { useSuspenseQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { IssueDetails } from './issue-details'

export function IssuePage() {
  const { project } = useScope()
  const { issueId } = useParams({ from: '/_app/issues/$issueId' })
  const { data } = useSuspenseQuery(queries.issue(project, issueId))
  return <IssueDetails issue={data} />
}
