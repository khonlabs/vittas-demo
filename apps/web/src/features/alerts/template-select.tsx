import { useId, useState } from 'react'
import { Field, FieldLabel } from '~/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { ALERT_TEMPLATES, type AlertTemplate } from './templates'

const BLANK = 'Blank rule'

type TemplateSelectProps = { initial?: AlertTemplate; onChange: (template?: AlertTemplate) => void }

/** Every template, also those for what another rule already watches. It keeps its name when the fields below are changed. */
export function TemplateSelect({ initial, onChange }: TemplateSelectProps) {
  const id = useId()
  const [name, setName] = useState(initial?.name ?? null)
  const choose = (next: string | null) => {
    setName(next)
    onChange(ALERT_TEMPLATES.find((template) => template.name === next))
  }
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={id}>Start from</FieldLabel>
      <Select value={name} onValueChange={choose}>
        <SelectTrigger id={id} className="h-10! w-full">
          <SelectValue>{name ?? BLANK}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectItem value={null} className="h-9">
            {BLANK}
          </SelectItem>
          {ALERT_TEMPLATES.map((template) => (
            <SelectItem key={template.name} value={template.name} className="h-9">
              {template.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
