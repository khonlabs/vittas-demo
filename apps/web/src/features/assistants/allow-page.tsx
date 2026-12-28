import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { useLocation, useSearch } from '@tanstack/react-router'
import type { AssistantRequest } from '@vittas/contracts'
import { type ReactNode, useState } from 'react'
import { FocusPage, PageHeader, TextLink } from '~/components/page'
import { EmptyState } from '~/components/states'
import { Button } from '~/components/ui/button'
import { useSignOut } from '~/hooks/use-sign-out'
import { DisconnectedIcon } from '~/icons'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useCurrentUser } from '~/lib/session'
import { OrganizationChoice } from './organization-choice'

/** The user decides here whether an AI assistant may read Vittas for them, and which organizations. */
export function AllowPage() {
  const { request } = useSearch({ from: '/_focus/assistants/allow' })
  const { data: assistant } = useSuspenseQuery(queries.assistantRequest(request))
  const [organizations, setOrganizations] = useState(assistant.organizations)
  const answer = useMutation({
    mutationFn: (allowed: string[] | null) => api.answerAssistantRequest({ request, organizations: allowed }),
    meta: { refresh: false },
    onSuccess: ({ url }) => window.location.assign(url),
  })
  // An app on the device opens next to this page, which stays open
  if (answer.isSuccess) return <Answered name={assistant.name} allowed={answer.variables !== null} />
  return (
    <FocusPage className="max-w-md">
      <PageHeader
        title={`Allow ${assistant.name} to read Vittas?`}
        note="It can read every project of the organizations you choose, and it can't change anything. What it reads goes to the company that runs it."
      />
      <Details assistant={assistant}>
        <OrganizationChoice value={organizations} onChange={setOrganizations} />
      </Details>
      <Caution assistant={assistant} />
      {answer.error && (
        <p role="alert" className="mt-4 text-critical-ink">
          {answer.error.message}
        </p>
      )}
      <div className="mt-6 flex flex-wrap gap-3">
        <Button
          size="lg"
          focusableWhenDisabled
          disabled={answer.isPending || organizations.length === 0}
          onClick={() => answer.mutate(organizations)}
        >
          Allow
        </Button>
        <Button variant="outline" size="lg" disabled={answer.isPending} onClick={() => answer.mutate(null)}>
          Don't allow
        </Button>
      </div>
    </FocusPage>
  )
}

type DetailsProps = { assistant: AssistantRequest; children: ReactNode }

function Details({ assistant: { website, returnsTo }, children }: DetailsProps) {
  const { email } = useCurrentUser()
  const { href } = useLocation()
  const signOut = useSignOut(href)
  return (
    <dl className="divide-y border-y">
      <Detail label="Name confirmed by">{website ?? 'Nobody'}</Detail>
      <Detail label="Access goes to">{returnsTo ?? 'An app on this device'}</Detail>
      <Detail label="Can read">{children}</Detail>
      <Detail label="Your account">
        {email}{' '}
        <Button
          variant="link"
          className="h-auto p-0"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          Use another account
        </Button>
      </Detail>
    </dl>
  )
}

const Detail = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid gap-x-4 px-3 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="break-words">{children}</dd>
  </div>
)

/** Any app can ask for access under a well-known name, so the user is the last one who can notice. */
function Caution({ assistant: { name, website, returnsTo } }: { assistant: AssistantRequest }) {
  if (website && returnsTo) return null
  return (
    <p className="mt-4 text-warn-ink">
      Only allow this if you are connecting {name} right now.{' '}
      {website ? 'Any app on this device could use its name.' : 'Any app could call itself that.'}
    </p>
  )
}

const Answered = ({ name, allowed }: { name: string; allowed: boolean }) => (
  <FocusPage className="max-w-md">
    <PageHeader
      title={allowed ? `${name} can now read Vittas` : `${name} did not get access`}
      note={
        allowed
          ? `Go back to ${name} to ask your first question. You can close this page.`
          : 'You can close this page.'
      }
    />
    {allowed && <TextLink to="/account/assistants">See your AI assistants</TextLink>}
  </FocusPage>
)

/** The assistant has to ask again, so trying this page again won't help. */
export const RequestExpired = () => (
  <EmptyState
    picture={DisconnectedIcon}
    title={<h1>This request has expired</h1>}
    action={<TextLink to="/">Go to Vittas</TextLink>}
  >
    Go back to your AI assistant and connect again.
  </EmptyState>
)
