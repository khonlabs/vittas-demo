import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import type { Organization, OrganizationInput } from '@vittas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { List, PageHeader, Section, TextLink } from '~/components/page'
import { OrganizationForm } from '~/features/organizations/organization-form'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useCanEdit, useOrganization, useProjectsIn } from '~/lib/scope'
import { useCurrentUser } from '~/lib/session'

export function OrganizationSettingsPage() {
  const organization = useOrganization()
  const canEdit = useCanEdit()
  return (
    // A half-typed name belongs to the previous organization
    <div key={organization.id}>
      <PageHeader
        title={organization.name}
        note="Only people in this organization can see its projects and their data."
      />
      <div className="space-y-section">
        {canEdit && <RenameOrganization organization={organization} />}
        <LeaveOrganization organization={organization} />
        {organization.role === 'owner' && <DeleteOrganization organization={organization} />}
      </div>
    </div>
  )
}

function RenameOrganization({ organization }: { organization: Organization }) {
  const rename = useMutation({
    mutationFn: (input: OrganizationInput) => api.renameOrganization(organization.id, input),
    onSuccess: () => toast.success('Name saved'),
  })
  return (
    <Section title="Rename">
      <OrganizationForm
        name={organization.name}
        action="Save"
        error={rename.error}
        onSubmit={rename.mutateAsync}
      />
    </Section>
  )
}

/** A full reload, so data from an organization the user can no longer see doesn't stay in memory. */
const useExit = (exit: () => Promise<unknown>) =>
  useMutation({
    mutationFn: exit,
    meta: { refresh: false },
    onSuccess: () => window.location.assign('/'),
    onError: (error) => toast.error(error.message),
  })

function LeaveOrganization({ organization }: { organization: Organization }) {
  const me = useCurrentUser()
  const { data: members } = useSuspenseQuery(queries.members(organization.id))
  const leave = useExit(() => api.removeMember(organization.id, me.id))
  const hasOtherOwner = members.some((member) => member.role === 'owner' && member.id !== me.id)
  if (organization.role === 'owner' && !hasOtherOwner)
    return (
      <Section
        title="Leave organization"
        note={
          <>
            You are the only owner. Make someone else an owner on the{' '}
            <TextLink to="/organization/members">members page</TextLink> before you leave.
          </>
        }
      />
    )
  return (
    <Section
      title="Leave organization"
      note="You will no longer see its projects, unless someone invites you back."
    >
      <ConfirmButton
        variant="outline"
        size="lg"
        disabled={leave.isPending}
        title={`Leave ${organization.name}?`}
        description="Your account and your other organizations stay as they are."
        action="Leave organization"
        onConfirm={() => leave.mutate()}
      >
        Leave organization
      </ConfirmButton>
    </Section>
  )
}

/** One click must not take the data of several projects with it, so each one is moved or deleted on its own first. The API refuses it as well. */
function DeleteOrganization({ organization }: { organization: Organization }) {
  const projects = useProjectsIn(organization.id)
  const remove = useExit(() => api.deleteOrganization(organization.id))
  if (projects.length > 0)
    return (
      <Section
        title="Delete organization"
        note={
          <>
            {projects.length === 1
              ? "Move or delete its project first, at the end of the project's settings."
              : `Move or delete its ${projects.length} projects first, at the end of the settings of each.`}{' '}
            To be able to bring everything back,{' '}
            <TextLink to="/organization/transfer">export the organization</TextLink> before that.
          </>
        }
      >
        <List>
          {projects.map(({ slug, name, sample }) => (
            <li key={slug} className="list-row flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{name}</p>
                <p className="truncate text-xs text-muted-foreground">{sample ? 'Sample data' : slug}</p>
              </div>
              <TextLink
                to="/settings/project"
                search={{ project: slug, service: undefined }}
                hash={sample ? 'delete' : 'move'}
                aria-label={`Open the settings of ${name}`}
              >
                Open settings
              </TextLink>
            </li>
          ))}
        </List>
      </Section>
    )
  return (
    <Section
      title="Delete organization"
      note="It has no projects, so only its settings are lost. The members keep their accounts."
    >
      <ConfirmButton
        variant="destructive"
        size="lg"
        disabled={remove.isPending}
        title={`Delete ${organization.name}?`}
        description="Everyone in it loses access right away. This can't be undone."
        action="Delete organization"
        typeToConfirm={organization.name}
        onConfirm={() => remove.mutate()}
      >
        Delete organization
      </ConfirmButton>
    </Section>
  )
}
