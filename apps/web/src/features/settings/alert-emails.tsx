import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Organization } from '@vitthas/contracts'
import { toast } from 'sonner'
import { List, Section } from '~/components/page'
import { Label } from '~/components/ui/label'
import { Switch } from '~/components/ui/switch'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useOrganizations } from '~/lib/scope'
import { useCurrentUser } from '~/lib/session'

/** The team decides what goes to everyone. Each person decides whether it reaches their own inbox. */
export function AlertEmails() {
  const organizations = useOrganizations()
  const { email } = useCurrentUser()
  if (organizations.length === 0) return null
  return (
    <Section
      title="Alert emails"
      note={`Messages that go to everyone in an organization are sent to ${email}. If you turn them off, the rest of your team still gets them.`}
    >
      <List className="max-w-xl">
        {organizations.map((organization) => (
          <AlertEmailsOf key={organization.id} organization={organization} />
        ))}
      </List>
    </Section>
  )
}

function AlertEmailsOf({ organization: { id, name, alertEmails } }: { organization: Organization }) {
  const client = useQueryClient()
  const { queryKey } = queries.organizations()
  const change = useMutation({
    mutationFn: (on: boolean) => api.setAlertEmails(id, on),
    onMutate: async (on) => {
      await client.cancelQueries({ queryKey })
      const previous = client.getQueryData(queryKey)
      client.setQueryData(queryKey, (all) => all?.map((o) => (o.id === id ? { ...o, alertEmails: on } : o)))
      return { previous }
    },
    onError: (error, _on, context) => {
      client.setQueryData(queryKey, context?.previous)
      toast.error(error.message)
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey }),
        // It says how many people an email to everyone reaches
        client.invalidateQueries({ queryKey: ['destinations', id] }),
      ]),
  })
  return (
    <li className="list-row">
      <Label className="justify-between gap-4 text-sm">
        <span className="min-w-0 break-words">{name}</span>
        <Switch checked={alertEmails} onCheckedChange={(on) => change.mutate(on)} />
      </Label>
    </li>
  )
}
