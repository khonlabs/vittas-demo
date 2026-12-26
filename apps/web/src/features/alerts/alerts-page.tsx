import { useSuspenseQuery } from '@tanstack/react-query'
import { AnimatePresence, m } from 'motion/react'
import { PageHeader, Section } from '~/components/page'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { SheetTrigger } from '~/components/ui/sheet'
import { AlertsIcon, PlusIcon } from '~/icons'
import { count } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { RuleCard } from './rule-card'
import { newRule, NewRuleSheet } from './rule-sheet'
import { TemplateList } from './template-list'
import { unusedTemplates } from './templates'

export function AlertsPage() {
  const { project } = useScope()
  const canEdit = useCanEdit()
  const { data } = useSuspenseQuery(queries.alerts(project))
  const firing = data.filter((r) => r.firing).length
  const templates = canEdit ? unusedTemplates(data) : []
  return (
    <>
      <PageHeader
        title={firing ? `${count(firing, 'alert')} firing` : 'No alerts firing'}
        note="Sends a webhook or an email when a value goes above its limit."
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
        <ul className="grid gap-4">
          <AnimatePresence initial={false} mode="popLayout">
            {data.map((rule) => (
              <m.li
                key={rule.id}
                layout="position"
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.3, ease: [0.25, 1, 0.5, 1] }}
              >
                <RuleCard rule={rule} />
              </m.li>
            ))}
          </AnimatePresence>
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
          className={data.length ? 'mt-12' : undefined}
        >
          <TemplateList templates={templates} />
        </Section>
      )}
      {canEdit && <NewRuleSheet latest={data[0]} />}
    </>
  )
}
