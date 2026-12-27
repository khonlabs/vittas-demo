import { useStore } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type DestinationInput, DestinationInputSchema, type ManagedDestination } from '@vitthas/contracts'
import { type ReactElement, useState } from 'react'
import { toast } from 'sonner'
import { EmailMissing } from '~/components/email-missing'
import { Choice, useAppForm, validateOnSubmit } from '~/components/form'
import { Segmented } from '~/components/segmented'
import { SendTest } from '~/components/send-test'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '~/components/ui/dialog'
import { api } from '~/lib/api'
import { ADDED_DESTINATIONS } from '~/lib/destinations'
import { queries } from '~/lib/queries'
import { useOrganization } from '~/lib/scope'

const KINDS = Object.keys(ADDED_DESTINATIONS) as DestinationInput['kind'][]
const NEW: DestinationInput = { kind: 'webhook', name: '', target: '' }

type DestinationDialogProps = {
  /** The one to edit. Without it, the dialog adds a new one. */
  destination?: ManagedDestination & { kind: DestinationInput['kind'] }
  trigger: ReactElement
  /** For a form that adds one while it is being filled in */
  onAdded?: (id: string) => void
}

/** Adds or edits a place that every rule of the organization can send to. */
export function DestinationDialog({ destination, trigger, onAdded }: DestinationDialogProps) {
  const [open, setOpen] = useState(false)
  const { name } = useOrganization()
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent className="gap-5 p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base leading-snug">
            {destination ? `Edit ${destination.name}` : 'Add a destination'}
          </DialogTitle>
          <DialogDescription>
            {destination
              ? 'The change counts for every rule that sends here.'
              : `Every alert rule of ${name} can send here.`}
          </DialogDescription>
        </DialogHeader>
        <DestinationForm
          destination={destination}
          onSaved={(id, name) => {
            setOpen(false)
            // The form that asked for it shows it as chosen, so it needs no message on top of its buttons
            if (onAdded) onAdded(id)
            else toast.success(`${destination ? 'Saved' : 'Added'} ${name}`)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

/** Saves and gives back the ID, which a new destination only has after that. */
function useSaveDestination(organization: string, id: string | undefined) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (input: DestinationInput) => {
      if (!id) return api.addDestination(organization, input)
      await api.updateDestination(organization, id, input)
      return { id }
    },
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['destinations', organization] }),
        // Rules show the names of their destinations
        client.invalidateQueries({ queryKey: ['alerts'] }),
      ]),
  })
}

type DestinationFormProps = Pick<DestinationDialogProps, 'destination'> & {
  onSaved: (id: string, name: string) => void
}

function DestinationForm({ destination, onSaved }: DestinationFormProps) {
  const { id: organization } = useOrganization()
  const save = useSaveDestination(organization, destination?.id)
  const { data } = useQuery({ ...queries.destinations(organization), throwOnError: false })
  const form = useAppForm({
    defaultValues: destination
      ? ({ kind: destination.kind, name: destination.name, target: destination.target! } as DestinationInput)
      : NEW,
    validationLogic: validateOnSubmit,
    validators: { onDynamic: DestinationInputSchema },
    onSubmit: ({ value }) =>
      save.mutateAsync(value).then(
        ({ id }) => onSaved(id, value.name || value.target),
        () => {},
      ),
  })
  const values = useStore(form.store, (state) => state.values)
  const complete = DestinationInputSchema.safeParse(values).data
  const emailMissing = values.kind === 'email' && data?.canEmail === false
  return (
    <form.AppForm>
      <form.FormBody error={save.error} className="space-y-5">
        {!destination && (
          <form.AppField
            name="kind"
            listeners={{ onChange: () => form.setFieldValue('target', '', { dontUpdateMeta: true }) }}
          >
            {(field) => (
              <Choice label="Send by">
                <Segmented
                  label="Kind of destination"
                  value={field.state.value}
                  onChange={field.handleChange}
                  options={KINDS.map((value) => ({ value, label: ADDED_DESTINATIONS[value].label }))}
                />
              </Choice>
            )}
          </form.AppField>
        )}
        {emailMissing ? (
          <EmailMissing />
        ) : (
          <>
            {values.kind === 'webhook' && (
              <form.AppField name="name">
                {(field) => <field.TextField label="Name" autoComplete="off" placeholder="#backend" />}
              </form.AppField>
            )}
            <form.AppField name="target">
              {(field) => <field.TextField {...ADDED_DESTINATIONS[values.kind].target} autoComplete="off" />}
            </form.AppField>
            <SendTest
              key={values.target}
              send={complete && (() => api.testDestination(organization, complete))}
              sent="Sent. Check that it arrived."
            />
          </>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="lg" />}>Cancel</DialogClose>
          <Button type="submit" size="lg" focusableWhenDisabled disabled={save.isPending || emailMissing}>
            {destination ? 'Save' : 'Add destination'}
          </Button>
        </DialogFooter>
      </form.FormBody>
    </form.AppForm>
  )
}
