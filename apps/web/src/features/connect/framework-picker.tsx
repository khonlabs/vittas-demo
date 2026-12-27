import { ADAPTERS, FRAMEWORKS } from '@vitthas/semantics'
import { useId } from 'react'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import type { Setup } from './snippets'

type Group = { language: string; options: { value: Setup; label: string }[] }

const GROUPS: Group[] = [
  ...[...Map.groupBy(ADAPTERS, (adapter) => FRAMEWORKS[adapter].language)].map(([language, adapters]) => ({
    language,
    options: adapters.map((value) => ({ value, label: FRAMEWORKS[value].label })),
  })),
  { language: 'Others', options: [{ value: 'standard', label: 'OpenTelemetry' }] },
]

type FrameworkPickerProps = { value: Setup; onChange: (value: Setup) => void }

export const FrameworkPicker = ({ value, onChange }: FrameworkPickerProps) => (
  <ToggleGroup
    aria-label="Your app's framework"
    value={[value]}
    onValueChange={([next]) => next && onChange(next as Setup)}
    spacing={0}
    className="w-full flex-col items-stretch gap-3"
  >
    {GROUPS.map((group) => (
      <Row key={group.language} {...group} />
    ))}
  </ToggleGroup>
)

function Row({ language, options }: Group) {
  const id = useId()
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="grid items-center gap-x-4 gap-y-1.5 sm:grid-cols-[6rem_minmax(0,1fr)]"
    >
      <span id={id} className="text-xs text-muted-foreground">
        {language}
      </span>
      <div className="flex flex-wrap gap-2">
        {options.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="h-9 border border-border-button px-3! text-body aria-pressed:border-foreground aria-pressed:text-foreground"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </div>
    </div>
  )
}
