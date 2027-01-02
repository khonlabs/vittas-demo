import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Organization } from '@vittas/contracts'
import { cn } from 'cn'
import { type ReactNode, useState } from 'react'
import { ProjectMark } from '~/components/project-mark'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { ChevronsIcon, OrganizationIcon, PlusIcon, ProjectsIcon, SettingsIcon } from '~/icons'
import { useArea, useShownProject } from '~/lib/area'
import { frameworksOf } from '~/lib/frameworks'
import { queries } from '~/lib/queries'
import {
  useCanEdit,
  useOrganizationIfAny,
  useOrganizations,
  useProjectsIn,
  useScope,
  useSwitchProject,
} from '~/lib/scope'
import { useSettings } from '~/lib/settings-sections'
import { titleOf, toneOf } from '~/lib/situation'

const TRIGGER =
  'flex h-9 min-w-0 items-center gap-2 px-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted'

const INK = { critical: 'text-critical-ink', warn: 'text-warn-ink' }

/** Says where you are, and switches project and organization. What is wrong in a project shows which one needs a look. */
export function ProjectMenu() {
  const organization = useOrganizationIfAny()
  return organization ? <PlacesOf organization={organization} /> : <NoPlaces />
}

function PlacesOf({ organization }: { organization: Organization }) {
  const area = useArea()
  const project = useShownProject()
  const canEdit = useCanEdit()
  const projects = useProjectsIn(organization.id)
  const others = useOrganizations().filter(({ id }) => id !== organization.id)
  const { range } = useScope()
  const [opened, setOpened] = useState(false)
  // This needs data from every project, so wait until the menu opens
  const summaries = useQuery({
    ...queries.projectSummaries(organization.id, range),
    enabled: opened,
    throwOnError: false,
  })
  const switchProject = useSwitchProject()
  const settings = useSettings()
  const place = {
    project: project?.name,
    organization: organization.name,
    // These two are the same in every organization, so naming one would be misleading
    account: settings.account.title,
    server: settings.server.title,
  }[area]
  return (
    <DropdownMenu onOpenChange={(open) => open && setOpened(true)}>
      <DropdownMenuTrigger className={TRIGGER}>
        {project && (
          <span className="truncate text-muted-foreground max-md:hidden">
            {organization.name} <span className="text-axis">/</span>
          </span>
        )}
        <span className="truncate font-medium">{place}</span>
        <ChevronsIcon className="shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <Caption>{organization.name}</Caption>
        <DropdownMenuRadioGroup
          value={project?.slug ?? ''}
          onValueChange={(slug: string) => void switchProject(slug)}
        >
          {projects.map((p) => {
            const situation = summaries.data?.find((s) => s.slug === p.slug)?.situation
            const tone = situation && toneOf(situation)
            return (
              <DropdownMenuRadioItem key={p.slug} value={p.slug} closeOnClick className="gap-3 py-2">
                <ProjectMark name={p.name} />
                <span className="grid min-w-0 flex-1 leading-snug">
                  <span className="font-medium">{p.name}</span>
                  {situation && (tone === 'critical' || tone === 'warn') ? (
                    <span className={cn('truncate text-xs', INK[tone])}>{titleOf(situation)}</span>
                  ) : (
                    <span className="truncate text-xs text-muted-foreground">
                      {p.sample ? 'Sample data' : frameworksOf(p)}
                    </span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        <DropdownMenuItem className="h-9" render={<Link to="/projects" />}>
          <ProjectsIcon /> All projects
        </DropdownMenuItem>
        {canEdit && (
          <DropdownMenuItem
            className="h-9"
            render={<Link to="/projects/new" search={{ organization: organization.id }} />}
          >
            <PlusIcon /> Create project
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className="h-9" render={<Link to="/organization" />}>
          <SettingsIcon /> {settings.organization.title}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {others.length > 0 && <Caption>Switch organization</Caption>}
        {others.map(({ id, name }) => (
          <DropdownMenuItem
            key={id}
            className="h-9"
            render={
              <Link
                // The same page of the other organization, when the page is about one
                to={area === 'organization' ? '.' : '/'}
                search={{ organization: id, project: undefined, service: undefined }}
              />
            }
          >
            <OrganizationIcon /> <span className="truncate">{name}</span>
          </DropdownMenuItem>
        ))}
        <NewOrganization />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** For someone who is not in an organization, so there is nothing to switch to yet. */
function NoPlaces() {
  const area = useArea()
  const { account, server } = useSettings()
  const place = { account: account.title, server: server.title, organization: NONE, project: NONE }[area]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={TRIGGER}>
        <span className="truncate font-medium">{place}</span>
        <ChevronsIcon className="shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <Caption>{NONE}</Caption>
        <DropdownMenuItem className="h-9" render={<Link to="/projects" />}>
          <ProjectsIcon /> Getting started
        </DropdownMenuItem>
        <NewOrganization />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const NONE = 'No organization yet'

const NewOrganization = () => (
  <DropdownMenuItem className="h-9" render={<Link to="/organizations/new" />}>
    <PlusIcon /> Create organization
  </DropdownMenuItem>
)

const Caption = ({ children }: { children: ReactNode }) => (
  <p className="truncate px-2 pt-1.5 pb-1 text-xs text-muted-foreground">{children}</p>
)
