import { useQuery } from '@tanstack/react-query'
import { createLink } from '@tanstack/react-router'
import type { ComponentProps } from 'react'
import { Section } from '~/components/page'
import { Button } from '~/components/ui/button'
import { AlertsIcon, CloseIcon, DeployIcon, type Icon, InviteIcon } from '~/icons'
import { queries } from '~/lib/queries'
import { useCanEdit, useOrganization, useProject } from '~/lib/scope'
import { useUi } from '~/stores/ui'

/** What to set up after connecting an app, for people who can. Each step disappears once it is done. */
export function NextSteps() {
  const project = useProject()
  const organization = useOrganization()
  const hidden = useUi((s) => s.nextStepsHidden)
  const hide = useUi((s) => s.hideNextSteps)
  const options = { enabled: useCanEdit() && !hidden && !project.sample, throwOnError: false }
  const members = useQuery({ ...queries.members(organization.id), ...options })
  const alerts = useQuery({ ...queries.alerts(project.slug), ...options })
  const deploys = useQuery({
    ...queries.deploys({ project: project.slug, environment: 'all', service: 'all' }),
    ...options,
  })

  const alone = members.data?.length === 1
  const unwatched = alerts.data?.length === 0
  // The first version that CI reports is a deploy, but there is nothing to compare it with yet
  const oneVersion = deploys.data?.every(({ previousVersion }) => previousVersion === null)
  if (!options.enabled || !(alone || unwatched || oneVersion)) return null
  return (
    <Section
      title="Next steps"
      className="mt-section"
      actions={
        <Button variant="ghost" size="sm" onClick={hide}>
          <CloseIcon /> Hide
        </Button>
      }
    >
      <ul className="grid border-y max-md:divide-y md:auto-cols-fr md:grid-flow-col md:divide-x">
        {oneVersion && (
          <StepLink
            to="/settings/connect"
            icon={DeployIcon}
            title="Compare your next deploy"
            note="The Vittas SDK notices new code by itself. With standard OpenTelemetry, set the version as the Connect page says."
          />
        )}
        {unwatched && (
          <StepLink
            to="/alerts"
            icon={AlertsIcon}
            title="Set up alerts"
            note="Start from a template, and know before your users do when an API is slow or failing."
          />
        )}
        {alone && (
          <StepLink
            to="/organization/members"
            icon={InviteIcon}
            title="Invite your team"
            note="Add an email, then copy the link and send it in chat."
          />
        )}
      </ul>
    </Section>
  )
}

type StepProps = Omit<ComponentProps<'a'>, 'title'> & { icon: Icon; title: string; note: string }

const StepLink = createLink(({ icon: Icon, title, note, ...props }: StepProps) => (
  <li className="list-row flex gap-3 md:p-4">
    <Icon className="mt-0.5 size-5 shrink-0 text-foreground" />
    <div className="min-w-0">
      <a {...props} className="row-link font-medium">
        {title}
      </a>
      <p className="text-xs text-pretty text-muted-foreground">{note}</p>
    </div>
  </li>
))
