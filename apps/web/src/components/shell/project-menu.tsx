import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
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
import { count } from '~/lib/format'
import { frameworksOf } from '~/lib/frameworks'
import { queries } from '~/lib/queries'
import {
  useCanEdit,
  useOrganization,
  useOrganizations,
  useProjectsIn,
  useScope,
  useSwitchProject,
} from '~/lib/scope'
import { useSettings } from '~/lib/settings-sections'

/** Says where you are, and switches project and organization. Open error counts show which project needs a look. */
export function ProjectMenu() {
  const area = useArea()
  const project = useShownProject()
  const organization = useOrganization()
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
      <DropdownMenuTrigger className="flex h-9 min-w-0 items-center gap-2 px-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted">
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
            const open = summaries.data?.find((s) => s.slug === p.slug)?.openErrors
            return (
              <DropdownMenuRadioItem key={p.slug} value={p.slug} closeOnClick className="gap-3 py-2">
                <ProjectMark name={p.name} className="bg-accent text-foreground" />
                <span className="grid min-w-0 flex-1 leading-snug">
                  <span className="font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {p.sample ? 'Sample data' : frameworksOf(p)}
                  </span>
                </span>
                {!!open && <span className="shrink-0 text-critical-ink">{count(open, 'open error')}</span>}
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
        <DropdownMenuItem className="h-9" render={<Link to="/organizations/new" />}>
          <PlusIcon /> Create organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const Caption = ({ children }: { children: ReactNode }) => (
  <p className="truncate px-2 pt-1.5 pb-1 text-xs text-muted-foreground">{children}</p>
)
