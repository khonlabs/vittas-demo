import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import type { Assistant } from '@vitthas/contracts'
import { isLoopback } from '@vitthas/core/link'
import { toast } from 'sonner'
import { CodeBlock } from '~/components/code-block'
import { ConfirmButton } from '~/components/confirm-button'
import { List, PageHeader, Section } from '~/components/page'
import { OpenOutsideIcon } from '~/icons'
import { api } from '~/lib/api'
import { day } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useOrganizations } from '~/lib/scope'
import { ChangeAccess } from './change-access'
import { DEVICE_CLIENTS, ONLINE_CLIENTS } from './clients'

export function AssistantsPage() {
  const { address, connected } = useSuspenseQuery(queries.assistants()).data
  return (
    <>
      <PageHeader
        title="AI assistants"
        note="Ask Claude, ChatGPT or another assistant why your backend broke. It reads the organizations you choose, and it can't change anything."
      />
      <div className="space-y-section">
        {connected.length > 0 && <Connected assistants={connected} />}
        <Section title="Connect an assistant">
          {address ? <Connect address={address} /> : <NeedsHttps />}
        </Section>
      </div>
    </>
  )
}

function Connected({ assistants }: { assistants: Assistant[] }) {
  const queryClient = useQueryClient()
  const organizations = useOrganizations()
  const namesOf = ({ organizations: chosen }: Assistant) =>
    organizations.filter(({ id }) => chosen.includes(id)).map(({ name }) => name)
  const disconnect = useMutation({
    mutationFn: ({ id }: Assistant) => api.disconnectAssistant(id),
    onSuccess: async (_, { name }) => {
      await queryClient.invalidateQueries(queries.assistants())
      toast.success(`Disconnected ${name}`)
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <Section title="Connected">
      <List>
        {assistants.map((assistant) => (
          <li key={assistant.id} className="list-row flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-48 flex-1">
              <p className="truncate font-medium">{assistant.name}</p>
              <p className="break-words">Can read {namesOf(assistant).join(', ') || 'nothing'}</p>
              <p className="text-xs text-muted-foreground">
                {assistant.website ? `${assistant.website}, connected` : 'Connected'} on{' '}
                {day(assistant.connectedAt)}
              </p>
            </div>
            <div className="flex gap-2">
              <ChangeAccess assistant={assistant} />
              <ConfirmButton
                variant="outline"
                aria-label={`Disconnect ${assistant.name}`}
                title={`Disconnect ${assistant.name}?`}
                description="It can't read Vitthas from now on. To use it again, connect it again from the assistant."
                action="Disconnect"
                onConfirm={() => disconnect.mutate(assistant)}
              >
                Disconnect
              </ConfirmButton>
            </div>
          </li>
        ))}
      </List>
    </Section>
  )
}

function Connect({ address }: { address: string }) {
  const local = isLoopback(new URL(address).hostname)
  const clients = local ? DEVICE_CLIENTS : [...ONLINE_CLIENTS, ...DEVICE_CLIENTS]
  return (
    <div className="space-y-6">
      <p>Give this address to the assistant. It then opens Vitthas, where you sign in and allow it.</p>
      <CodeBlock title="MCP server address" code={address} />
      {local && (
        <p className="text-warn-ink">
          Only apps on the machine that runs Vitthas can use this address. To connect Claude, ChatGPT, Grok or
          Gemini, Vitthas needs a domain with HTTPS that is open to the internet, set in PUBLIC_URL.
        </p>
      )}
      <List>
        {clients.map(({ name, steps, guide, command }) => (
          <li key={name} className="list-row space-y-3 py-4">
            <div>
              <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="font-medium">{name}</span>
                {guide && (
                  <a
                    href={guide}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-link underline decoration-link/40 underline-offset-4 hover:decoration-current"
                  >
                    Guide for {name} <OpenOutsideIcon className="size-3.5" />
                  </a>
                )}
              </p>
              <p className="mt-1 text-muted-foreground">{steps}</p>
            </div>
            {command && <CodeBlock title="Terminal" code={command(address)} />}
          </li>
        ))}
      </List>
    </div>
  )
}

/** The OAuth standard doesn't allow plain HTTP, because anyone on the way could read the access. */
const NeedsHttps = () => (
  <p className="border border-dashed p-5">
    Assistants only connect over HTTPS. Ask the person who installed Vitthas to give it a domain with HTTPS
    and to set PUBLIC_URL to that address.
  </p>
)
