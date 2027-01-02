import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { List, PageHeader, Section, TextLink } from '~/components/page'
import { EmptyState } from '~/components/states'
import { useIsLate } from '~/hooks/use-is-late'
import { UptimeIcon } from '~/icons'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { describeOutage } from '~/lib/uptime'
import { AddCheck } from './add-check'
import { CheckRow } from './check-row'

/** Can people reach it? Everything else in Vittas comes from the app, which says nothing once it is down. */
export function UptimePage() {
  const { project } = useScope()
  const canEdit = useCanEdit()
  const { data: checks } = useSuspenseQuery(queries.uptime(project))
  const down = checks.filter(({ status }) => status === 'down')
  const isLate = useIsLate('check-uptime')
  const allUp = !isLate && checks.length > 0 && checks.every((check) => check.status === 'up')
  return (
    <>
      <PageHeader
        title={down.length > 0 ? describeOutage(down) : allUp ? 'Every address is up' : 'Uptime'}
        note="Vittas calls each address from the server it runs on, and keeps whether it answered and how long that took."
      />
      {checks.length > 0 && (
        <List>
          {checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
        </List>
      )}
      {checks.length > 0 && canEdit && <NobodyIsTold project={project} />}
      {checks.length === 0 && !canEdit && (
        <EmptyState picture={UptimeIcon} title="No addresses yet">
          You will see them here once an owner or admin adds one.
        </EmptyState>
      )}
      {canEdit && (
        <Section
          className={checks.length > 0 ? 'mt-section' : undefined}
          title={checks.length > 0 ? 'Check another address' : 'Check your first address'}
          note="Use the address of a health check, such as /health, so the checks don't count as requests of your users."
        >
          <AddCheck />
        </Section>
      )}
    </>
  )
}

/** People who add an address expect a message when it goes down, but only a rule sends one. */
function NobodyIsTold({ project }: { project: string }) {
  const { data: rules } = useQuery({ ...queries.alerts(project), throwOnError: false })
  if (!rules || rules.some(({ condition, enabled }) => condition.metric === 'down' && enabled)) return null
  return (
    <p className="mt-4 text-muted-foreground">
      Nobody gets a message when an address goes down.{' '}
      <TextLink to="/alerts">Choose who does on the Alerts page</TextLink>.
    </p>
  )
}
