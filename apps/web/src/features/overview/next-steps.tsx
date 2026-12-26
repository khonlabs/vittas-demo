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
  const deploys = useQuery({ ...queries.deploys(project.slug), ...options })

  const alone = members.data?.length === 1
  const unwatched = alerts.data?.length === 0
  // The first version seen counts as one deploy, but there is nothing to compare it with yet
  const oneVersion = deploys.data && deploys.data.length < 2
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
      <ul className="grid gap-3 md:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">
        {oneVersion && (
          <StepLink
            to="/connect"
            icon={DeployIcon}
            title="Compare your next deploy"
            note="The Vitthas SDK notices new code by itself. With standard OpenTelemetry, set the version as the Connect page says."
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
            to="/settings/members"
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
  <li className="relative flex gap-3 border bg-card p-4 transition-colors hover:bg-muted/60">
    <Icon className="mt-0.5 size-5 text-primary" />
    <div className="min-w-0">
      <a {...props} className="row-link font-medium">
        {title}
      </a>
      <p className="text-xs text-pretty text-muted-foreground">{note}</p>
    </div>
  </li>
))
