import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { BackLink, FocusPage, PageHeader, TextLink } from '~/components/page'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useCurrentUser } from '~/lib/session'
import { OrganizationForm } from './organization-form'

export function NewOrganizationPage() {
  const navigate = useNavigate()
  const { data: organizations } = useSuspenseQuery(queries.organizations())
  // As it was when the page opened. The new one joins the list before the next page shows.
  const [hasOther] = useState(organizations.length > 0)
  const create = useMutation({
    mutationFn: api.createOrganization,
    onSuccess: ({ id }) =>
      navigate({ to: hasOther ? '/projects' : '/projects/new', search: { organization: id } }),
  })
  return (
    <FocusPage>
      <PageHeader
        back={hasOther && <BackLink to="/">Back</BackLink>}
        title={hasOther ? 'Create organization' : 'Create your organization'}
        note="It holds your projects and the people who work on them. Only the people you invite can see them."
      />
      <OrganizationForm
        action="Create organization"
        error={create.error}
        onSubmit={create.mutateAsync}
        wide
      />
      {!hasOther && <NoOrganization />}
    </FocusPage>
  )
}

/** For people who just signed up, were removed from their last organization or deleted their own. */
function NoOrganization() {
  const { email } = useCurrentUser()
  return (
    <aside className="mt-8 space-y-3 text-muted-foreground">
      <p>Does your team use Vittas already? Ask them for an invite link for {email}, and open it instead.</p>
      <TextLink to="/projects">Do this later</TextLink>
    </aside>
  )
}
