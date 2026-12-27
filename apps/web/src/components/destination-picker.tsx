import { useQuery } from '@tanstack/react-query'
import type { Destinations, ManagedDestination } from '@vitthas/contracts'
import { DestinationDialog } from '~/components/destination-dialog'
import { EmailMissing } from '~/components/email-missing'
import { Choice } from '~/components/form'
import { Button } from '~/components/ui/button'
import { Checkbox, CheckboxGroup } from '~/components/ui/checkbox'
import { Label } from '~/components/ui/label'
import { PlusIcon } from '~/icons'
import { describeDestination, DESTINATION_ICONS } from '~/lib/destinations'
import { queries } from '~/lib/queries'
import { useOrganization } from '~/lib/scope'

type DestinationPickerProps = {
  label: string
  /** Ids of the chosen destinations */
  value: string[]
  onChange: (destinations: string[]) => void
  error?: string
}

/** Chooses from the destinations of the organization, and adds one without leaving the form. */
export function DestinationPicker({ label, value, onChange, error }: DestinationPickerProps) {
  const { id: organization } = useOrganization()
  const found = useQuery({ ...queries.destinations(organization), throwOnError: false })
  return (
    <Choice label={label} error={error ?? found.error?.message}>
      {found.data && (
        <CheckboxGroup
          aria-label={label}
          className="divide-y border"
          value={value}
          onValueChange={(next) => onChange(next)}
        >
          {found.data.destinations.map((destination) => (
            <Option
              key={destination.id}
              destination={destination}
              found={found.data}
              chosen={value.includes(destination.id)}
            />
          ))}
        </CheckboxGroup>
      )}
      {found.data?.canEmail === false && <EmailMissing />}
      <DestinationDialog
        onAdded={(id) => onChange([...value, id])}
        trigger={
          <Button type="button" variant="outline" size="lg" className="w-fit!">
            <PlusIcon /> Add a destination
          </Button>
        }
      />
    </Choice>
  )
}

type OptionProps = { destination: ManagedDestination; found: Destinations; chosen: boolean }

function Option({ destination, found: { canEmail, people }, chosen }: OptionProps) {
  const { id, kind, name } = destination
  const KindIcon = DESTINATION_ICONS[kind]
  return (
    <Label className="items-start gap-3 px-3 py-2.5 text-sm leading-normal has-data-disabled:opacity-60">
      {/* One that was chosen before email was turned off can still be taken away. A disabled one must not dim the rest. */}
      <Checkbox
        name={id}
        className="mt-0.75 group-has-disabled/field:opacity-100"
        disabled={kind !== 'webhook' && !canEmail && !chosen}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium break-words">{name}</span>
        <span className="block text-xs font-normal text-muted-foreground">
          {describeDestination(destination, people)}
        </span>
      </span>
      <KindIcon className="mt-0.5 text-muted-foreground" />
    </Label>
  )
}

/** What a new rule or limit starts with. Without email, people have to add a webhook first. */
export const defaultDestinations = (found: Destinations | undefined) =>
  found?.canEmail ? found.destinations.flatMap(({ id, kind }) => (kind === 'everyone' ? id : [])) : []
