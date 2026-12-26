import type { AlertMetric } from '@vitthas/contracts'
import { describeCondition } from '@vitthas/core/alert'
import { ToneBadge } from '~/components/badges'
import { List } from '~/components/page'
import { SheetTrigger } from '~/components/ui/sheet'
import { ErrorIcon, type Icon, MoreFailuresIcon, PlusIcon, SlowerIcon } from '~/icons'
import { newRule } from './rule-sheet'
import type { AlertTemplate } from './templates'

/** The same as on the issues that these rules lead to */
const ICONS: Record<AlertMetric, Icon> = {
  p95: SlowerIcon,
  errorRate: MoreFailuresIcon,
  newError: ErrorIcon,
}

/** Ready-made rules. Choosing one opens the form with everything filled in but the destination. */
export const TemplateList = ({ templates }: { templates: AlertTemplate[] }) => (
  <List>
    {templates.map((template) => {
      const MetricIcon = ICONS[template.rule.metric]
      return (
        <li
          key={template.rule.name}
          className="relative flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted"
        >
          <MetricIcon className="mt-0.5 size-5" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <SheetTrigger handle={newRule} payload={template} className="row-link text-left font-medium">
                {template.rule.name}
              </SheetTrigger>
              {template.recommended && <ToneBadge tone="neutral">Recommended</ToneBadge>}
            </div>
            <p className="text-pretty text-muted-foreground">{template.why}</p>
            <p className="mt-1 text-xs">{describeCondition(template.rule)}</p>
          </div>
          <PlusIcon className="mt-0.5 text-muted-foreground" />
        </li>
      )
    })}
  </List>
)
