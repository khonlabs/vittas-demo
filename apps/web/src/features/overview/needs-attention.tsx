import { useQuery } from '@tanstack/react-query'
import { IssueGroups } from '~/components/issue-list'
import { Section, TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
import { Skeleton } from '~/components/ui/skeleton'
import { keepUp, queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'

const SHOWN = 6

/** What to look at first, together with the deploy that started it. Nothing at all when nothing is wrong, because the headline says so. */
export function NeedsAttention({ scope }: { scope: Scope }) {
  const issues = useQuery({
    ...queries.issues(scope.project, scope.service),
    ...keepUp(scope.range),
    throwOnError: false,
  })
  const open = issues.data?.filter((issue) => issue.status === 'open')
  if (open?.length === 0) return null
  return (
    <Section
      className="mt-section"
      title="Needs attention"
      actions={
        open && open.length > SHOWN && <TextLink to="/issues">View all {open.length} open issues</TextLink>
      }
    >
      {issues.isError ? (
        <SectionError query={issues} />
      ) : !open ? (
        <Skeleton className="h-40" />
      ) : (
        <IssueGroups issues={open.slice(0, SHOWN)} />
      )}
    </Section>
  )
}
