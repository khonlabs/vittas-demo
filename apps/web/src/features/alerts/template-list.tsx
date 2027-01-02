import type { AlertMetric } from '@vittas/contracts'
import { describeCondition } from '@vittas/core/alert'
import { ToneBadge } from '~/components/badges'
import { List } from '~/components/page'
import { SheetTrigger } from '~/components/ui/sheet'
import { type Icon, IssueIcon, MoreFailuresIcon, PlusIcon, SlowerIcon, UptimeIcon } from '~/icons'
import { watchAt } from './conditions'
import { newRule } from './rule-sheet'
import type { AlertTemplate } from './templates'

/** The same as on the pages that these rules lead to */
const ICONS: Record<AlertMetric, Icon> = {
  newIssue: IssueIcon,
  errorRate: MoreFailuresIcon,
  p95: SlowerIcon,
  down: UptimeIcon,
}

/** Ready-made rules. Choosing one opens the form with everything filled in but the destination. */
export const TemplateList = ({ templates }: { templates: AlertTemplate[] }) => (
  <List>
    {templates.map((template) => {
      const { name, watch, why, recommended } = template
      const MetricIcon = ICONS[watch.metric]
      return (
        <li key={name} className="list-row flex items-start gap-3">
          <MetricIcon className="mt-0.5 size-4" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <SheetTrigger handle={newRule} payload={template} className="row-link text-left font-medium">
                {name}
              </SheetTrigger>
              {recommended && <ToneBadge tone="neutral">Recommended</ToneBadge>}
            </div>
            <p className="text-pretty text-muted-foreground">{why}</p>
            <p className="mt-1 text-xs">
              {describeCondition(watchAt(watch, { environment: null, routeId: null }))}
            </p>
          </div>
          <PlusIcon className="mt-0.5 text-muted-foreground" />
        </li>
      )
    })}
  </List>
)
