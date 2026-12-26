import { Checkbox, CheckboxGroup } from '~/components/ui/checkbox'
import { FieldError } from '~/components/ui/field'
import { Label } from '~/components/ui/label'
import { useOrganizations } from '~/lib/scope'

type OrganizationChoiceProps = {
  /** Ids of the chosen organizations */
  value: string[]
  onChange: (organizations: string[]) => void
}

/** The organizations an assistant can read: as many as the user likes, but at least one. */
export function OrganizationChoice({ value, onChange }: OrganizationChoiceProps) {
  const organizations = useOrganizations()
  if (organizations.length === 0) return <p>Nothing yet. You are not in an organization.</p>
  return (
    <CheckboxGroup
      aria-label="Organizations it can read"
      className="space-y-2"
      value={value}
      onValueChange={onChange}
    >
      {organizations.map(({ id, name }) => (
        <Label key={id} className="items-start text-sm leading-normal">
          <Checkbox name={id} className="mt-0.75" />
          <span className="min-w-0 break-words">{name}</span>
        </Label>
      ))}
      {value.length === 0 && <FieldError>Choose at least one organization</FieldError>}
    </CheckboxGroup>
  )
}
