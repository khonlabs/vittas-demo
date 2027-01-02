import { useQuery } from '@tanstack/react-query'
import { isHarmless } from '@vittas/core/impact'
import { IssueGroups } from '~/components/issue-list'
import { Section, TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
import { Skeleton } from '~/components/ui/skeleton'
import { totalOf } from '~/lib/issue-lists'
import { queries } from '~/lib/queries'
import type { Scope } from '~/lib/search'

const SHOWN = 6

/** What to look at first, together with the deploy that started it. Nothing at all when nothing is wrong, because the headline says so. */
export function NeedsAttention({ scope }: { scope: Scope }) {
  const issues = useQuery({ ...queries.issues(scope), throwOnError: false })
  const open = issues.data && totalOf(issues.data.open).count
  // What the app handled can wait
  const urgent = issues.data?.items.filter(({ impact }) => !isHarmless(impact)).slice(0, SHOWN)
  if (urgent?.length === 0) return null
  return (
    <Section
      className="mt-section"
      title="Needs attention"
      actions={
        urgent &&
        open !== undefined &&
        open > urgent.length && <TextLink to="/issues">View all {open} open issues</TextLink>
      }
    >
      {urgent ? (
        <IssueGroups issues={urgent} />
      ) : issues.error ? (
        <SectionError query={issues} />
      ) : (
        <Skeleton className="h-40" />
      )}
    </Section>
  )
}
