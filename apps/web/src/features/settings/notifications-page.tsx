import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import type { DestinationInput, Destinations, ManagedDestination } from '@vitthas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { DestinationDialog } from '~/components/destination-dialog'
import { EmailMissing } from '~/components/email-missing'
import { List, PageHeader } from '~/components/page'
import { Button } from '~/components/ui/button'
import { DeleteIcon, EditIcon, PlusIcon, SendIcon } from '~/icons'
import { api } from '~/lib/api'
import { describeDestination, DESTINATION_ICONS } from '~/lib/destinations'
import { queries } from '~/lib/queries'
import { useOrganization } from '~/lib/scope'
import { useCurrentUser } from '~/lib/session'

/** Where messages of the organization go. Rules only point here, so an address is changed once for the whole team. */
export function NotificationsPage() {
  const organization = useOrganization()
  const { data } = useSuspenseQuery(queries.destinations(organization.id))
  return (
    <>
      <PageHeader
        title="Notifications"
        note={`Where alert rules and the monthly limit of ${organization.name} can send. A change here counts for every rule that uses it.`}
        actions={
          <DestinationDialog
            trigger={
              <Button size="lg" className="px-3.5">
                <PlusIcon /> Add a destination
              </Button>
            }
          />
        }
      />
      <List>
        {data.destinations.map((destination) => (
          <DestinationRow key={destination.id} destination={destination} found={data} />
        ))}
      </List>
      {!data.canEmail && (
        <div className="mt-6">
          <EmailMissing />
        </div>
      )}
    </>
  )
}

type DestinationRowProps = { destination: ManagedDestination; found: Destinations }

const isAdded = (
  destination: ManagedDestination,
): destination is ManagedDestination & { kind: DestinationInput['kind'] } => destination.kind !== 'everyone'

function DestinationRow({ destination, found: { people, canEmail } }: DestinationRowProps) {
  const { kind, name } = destination
  const { email } = useCurrentUser()
  const { test, remove } = useDestinationMutations(destination)
  const KindIcon = DESTINATION_ICONS[kind]
  return (
    <li className="list-row flex flex-wrap items-start gap-x-4 gap-y-3">
      <KindIcon className="mt-0.5 size-4" />
      <div className="min-w-52 flex-1">
        <h2 className="font-medium break-words">{name}</h2>
        <p className="text-xs text-muted-foreground">{describeDestination(destination, people)}</p>
        <p className="mt-1 max-w-[80ch] text-xs text-pretty">{usesOf(destination)}</p>
        {kind === 'everyone' && people.total > 1 && (
          <p className="mt-1 text-xs text-muted-foreground">
            Each person can turn these emails off in their account.
          </p>
        )}
      </div>
      <div className="flex items-center gap-1">
        {(kind === 'webhook' || canEmail) && (
          <Button
            variant="outline"
            size="lg"
            focusableWhenDisabled
            disabled={test.isPending}
            onClick={() => test.mutate(kind === 'everyone' ? email : name)}
          >
            <SendIcon /> {test.isPending ? 'Sending' : kind === 'everyone' ? 'Send me a test' : 'Send a test'}
          </Button>
        )}
        {isAdded(destination) && (
          <>
            <DestinationDialog
              destination={destination}
              trigger={
                <Button variant="ghost" size="icon-lg" aria-label={`Edit ${name}`}>
                  <EditIcon />
                </Button>
              }
            />
            <ConfirmButton
              variant="ghost"
              size="icon-lg"
              title={`Delete ${name}?`}
              aria-label={`Delete ${name}`}
              description="Rules that send here keep sending to their other destinations."
              action="Delete destination"
              onConfirm={() => remove.mutate()}
            >
              <DeleteIcon />
            </ConfirmButton>
          </>
        )}
      </div>
    </li>
  )
}

function useDestinationMutations({ id, name }: ManagedDestination) {
  const { id: organization } = useOrganization()
  const client = useQueryClient()
  const onError = (error: Error) => toast.error(error.message)
  return {
    test: useMutation({
      mutationFn: (_to: string) => api.testSavedDestination(organization, id),
      onSuccess: (_, to) => toast.success(`Sent a test to ${to}. Check that it arrived.`),
      onError,
    }),
    remove: useMutation({
      mutationFn: () => api.deleteDestination(organization, id),
      onSuccess: async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: ['destinations', organization] }),
          client.invalidateQueries({ queryKey: ['alerts'] }),
        ])
        toast.success(`Deleted ${name}`)
      },
      onError,
    }),
  }
}

const LISTED = new Intl.ListFormat('en', { type: 'conjunction' })

/** Such as "Used by New error in all projects, Slow checkout in Shop, and the monthly limit" */
function usesOf({ rules, usageLimit }: ManagedDestination) {
  const uses = [
    ...rules.map(({ name, project }) => `${name} in ${project ?? 'all projects'}`),
    ...(usageLimit ? ['the monthly limit'] : []),
  ]
  return uses.length > 0 ? `Used by ${LISTED.format(uses)}` : 'Nothing sends here yet'
}
