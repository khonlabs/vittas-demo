import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isAtLeast, type Organization, type Project } from '@vitthas/contracts'
import { useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { Section, TextLink } from '~/components/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { api } from '~/lib/api'
import { useOrganization, useOrganizations } from '~/lib/scope'

/** The person has to manage both organizations, like for creating a project in one and deleting it in the other. */
export function MoveProject({ project }: { project: Project }) {
  const from = useOrganization()
  const others = useOrganizations().filter(({ id, role }) => id !== from.id && isAtLeast(role, 'admin'))
  return (
    <Section
      id="move"
      className="scroll-mt-20"
      title="Move to another organization"
      note={
        others.length > 0 ? (
          'Its data, API keys, alert rules, issues and links go with it, so your apps keep sending without a change.'
        ) : (
          <>
            You can move it to an organization where you are an owner or admin, but {from.name} is the only
            one. <TextLink to="/organizations/new">Create organization</TextLink>
          </>
        )
      }
    >
      {others.length > 0 && <MoveTo others={others} from={from} project={project} />}
    </Section>
  )
}

type MoveToProps = { others: Organization[]; from: Organization; project: Project }

function MoveTo({ others, from, project }: MoveToProps) {
  const queryClient = useQueryClient()
  const [chosen, setChosen] = useState(others[0]!.id)
  // The person may have left the one they chose in another tab
  const to = others.find(({ id }) => id === chosen) ?? others[0]!
  const move = useMutation({
    mutationFn: () => api.moveProject(project.slug, { organizationId: to.id }),
    onSuccess: async () => {
      // The projects, usage and AI of both organizations change
      await queryClient.invalidateQueries()
      toast.success(`Moved ${project.name} to ${to.name}`)
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <div className="flex max-w-xl flex-wrap items-center gap-3">
      <Select value={to.id} onValueChange={(id) => id && setChosen(id)} disabled={move.isPending}>
        <SelectTrigger aria-label="Organization to move to" className="h-10! min-w-48 flex-1">
          <SelectValue>{to.name}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          {others.map(({ id, name }) => (
            <SelectItem key={id} value={id} className="py-2">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ConfirmButton
        variant="outline"
        size="lg"
        className="h-10 px-5"
        disabled={move.isPending}
        title={`Move ${project.name} to ${to.name}?`}
        description={`Everyone in ${to.name} can see it from then on. People who are only in ${from.name} lose access right away. Its alert rules send to everyone in ${to.name} until you choose other destinations. Its past usage then counts for ${to.name}.`}
        action="Move project"
        onConfirm={() => move.mutate()}
      >
        Move project
      </ConfirmButton>
    </div>
  )
}
