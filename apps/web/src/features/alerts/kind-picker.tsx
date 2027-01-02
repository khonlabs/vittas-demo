import type { IssueKind } from '@vittas/contracts'
import { ISSUE_KINDS } from '@vittas/core/issue-kind'
import { Choice } from '~/components/form'
import { Checkbox, CheckboxGroup } from '~/components/ui/checkbox'
import { Label } from '~/components/ui/label'
import { KINDS } from '~/lib/issue-kinds'

type KindPickerProps = { value: IssueKind[]; onChange: (kinds: IssueKind[]) => void; error?: string }

/** Chooses which kinds of issues a rule tells about */
export const KindPicker = ({ value, onChange, error }: KindPickerProps) => (
  <Choice label="Kinds of issues" error={error}>
    <CheckboxGroup
      aria-label="Kinds of issues"
      className="divide-y border"
      value={value}
      onValueChange={(chosen) => onChange(ISSUE_KINDS.filter((kind) => chosen.includes(kind)))}
    >
      {ISSUE_KINDS.map((kind) => {
        const { label, Icon } = KINDS[kind]
        return (
          <Label key={kind} className="gap-3 px-3 py-2.5 text-sm leading-normal">
            <Checkbox name={kind} />
            <span className="min-w-0 flex-1">{label}</span>
            <Icon className="text-muted-foreground" />
          </Label>
        )
      })}
    </CheckboxGroup>
  </Choice>
)
