import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { FullPageLink, ListWithPanel } from '~/components/side-panel'
import { Loaded } from '~/components/states'
import { queries } from '~/lib/queries'
import { useScope } from '~/lib/scope'
import { ErrorDetails } from './error-details'
import { IssueDetails } from './issue-details'

/** Issues on this page open in a panel. */
export const IssuesInPanel = ({ children }: { children: ReactNode }) => (
  <ListWithPanel
    kind="Issue"
    page={(issueId) => <PageOf id={issueId} />}
    details={(issueId) => <Details id={issueId} />}
  >
    {children}
  </ListWithPanel>
)

const useIssue = (id: string) => useQuery({ ...queries.issue(useScope().project, id), throwOnError: false })

function PageOf({ id }: { id: string }) {
  const { data } = useIssue(id)
  return data?.kind === 'error' ? (
    <FullPageLink
      to="/errors/$fingerprint"
      params={{ fingerprint: data.fingerprint }}
      state={{ fromPanel: true }}
    />
  ) : (
    <FullPageLink to="/issues/$issueId" params={{ issueId: id }} state={{ fromPanel: true }} />
  )
}

function Details({ id }: { id: string }) {
  const query = useIssue(id)
  return (
    <Loaded query={query}>
      {(issue) =>
        issue.kind === 'error' ? <ErrorOf fingerprint={issue.fingerprint} /> : <IssueDetails issue={issue} />
      }
    </Loaded>
  )
}

/** Errors also have a stack trace and a count, which come from another place. */
function ErrorOf({ fingerprint }: { fingerprint: string }) {
  const query = useQuery({ ...queries.error(useScope().project, fingerprint), throwOnError: false })
  return <Loaded query={query}>{(detail) => <ErrorDetails detail={detail} />}</Loaded>
}
