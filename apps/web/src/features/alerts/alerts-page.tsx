import { useSuspenseQuery } from '@tanstack/react-query'
import { PageHeader, Section, TextLink } from '~/components/page'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { SheetTrigger } from '~/components/ui/sheet'
import { useIsLate } from '~/hooks/use-is-late'
import { AlertsIcon, PlusIcon } from '~/icons'
import { count } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useProject, useScope } from '~/lib/scope'
import { countFiring } from './count-firing'
import { Rule } from './rule'
import { newRule, NewRuleSheet } from './rule-sheet'
import { TemplateList } from './template-list'
import { unusedTemplates } from './templates'

export function AlertsPage() {
  const { project } = useScope()
  const { mainEnvironment } = useProject()
  const canEdit = useCanEdit()
  const { data } = useSuspenseQuery(queries.alerts(project))
  const firing = countFiring(data)
  const isLate = useIsLate('evaluate-alerts')
  const templates = canEdit ? unusedTemplates(data, mainEnvironment) : []
  return (
    <>
      <PageHeader
        title={firing ? `${count(firing, 'alert')} firing` : isLate ? 'Alerts' : 'No alerts firing'}
        note={
          <>
            Tells your team when something new breaks, or when a value goes above its limit.
            {canEdit && (
              <>
                {' '}
                <TextLink to="/organization/notifications">Manage destinations</TextLink>
              </>
            )}
          </>
        }
        actions={
          canEdit && (
            <SheetTrigger handle={newRule} render={<Button size="lg" className="px-3.5" />}>
              <PlusIcon /> Create rule
            </SheetTrigger>
          )
        }
      />
      {data.length === 0 && !canEdit && (
        <EmptyState picture={AlertsIcon} title="No alert rules yet">
          You will see them here once an owner or admin creates one.
        </EmptyState>
      )}
      {data.length > 0 && (
        <ul className="divide-y border-y">
          {data.map((rule) => (
            <li key={rule.id} className="py-6">
              <Rule rule={rule} />
            </li>
          ))}
        </ul>
      )}
      {templates.length > 0 && (
        <Section
          title={data.length ? 'Not watched yet' : 'Start from a template'}
          note={
            data.length
              ? 'No rule watches these on all routes. Pick a template to add one.'
              : 'Alerts that suit any backend. Pick one, then say where to send it.'
          }
          className={data.length ? 'mt-section' : undefined}
        >
          <TemplateList templates={templates} />
        </Section>
      )}
      {canEdit && <NewRuleSheet latest={data[0]} />}
    </>
  )
}
