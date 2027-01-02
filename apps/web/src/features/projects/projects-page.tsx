import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Organization, Project, ProjectSummary, Range } from '@vittas/contracts'
import { frameworkLabel } from '@vittas/semantics'
import { ToneBadge } from '~/components/badges'
import { Card, CardGrid } from '~/components/card-grid'
import { SparkLine } from '~/components/charts/spark'
import { PageHeader, TextLink } from '~/components/page'
import { ProjectMark } from '~/components/project-mark'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button, buttonVariants } from '~/components/ui/button'
import { InviteIcon, PlusIcon, ProjectIcon } from '~/icons'
import { count, int, ms, percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import {
  searchForProject,
  useCanEdit,
  useOrganization,
  useOrganizationIfAny,
  useProjectsIn,
  useScope,
} from '~/lib/scope'
import { isWrong, titleOf, toneOf } from '~/lib/situation'
import { useSpeedName } from '~/lib/speeds'
import { NoOrganization } from './no-organization'
import { TrySample } from './try-sample'

export const ProjectsPage = () => (useOrganizationIfAny() ? <Projects /> : <NoOrganization />)

function Projects() {
  const { range } = useScope()
  const organization = useOrganization()
  const canEdit = useCanEdit()
  const projects = useProjectsIn(organization.id)
  const { data, isPlaceholderData } = useQuery(queries.projectSummaries(organization.id, range))
  if (!data) return <PageSkeleton />
  if (projects.length === 0)
    return canEdit ? (
      <NoProjects organization={organization} />
    ) : (
      <NoProjectsYet organization={organization} />
    )
  return (
    <Stale active={isPlaceholderData}>
      <PageHeader
        title={headline(data)}
        note={`Every project in ${organization.name}`}
        actions={canEdit && <NewProjectLink organization={organization} />}
      />
      <CardGrid className="md:grid-cols-2 2xl:grid-cols-3">
        {projects.map((project) => {
          // A new project has no numbers until the next load
          const summary = data.find((s) => s.slug === project.slug)
          return summary && <ProjectCard key={project.id} project={project} summary={summary} range={range} />
        })}
      </CardGrid>
    </Stale>
  )
}

const NewProjectLink = ({ organization }: { organization: Organization }) => (
  <Link
    to="/projects/new"
    search={{ organization: organization.id }}
    className={buttonVariants({ size: 'lg', className: 'px-4' })}
  >
    <PlusIcon /> Create project
  </Link>
)

/** For a new organization, inviting people first or creating a project first are both fine. */
const NoProjects = ({ organization }: { organization: Organization }) => (
  <div className="mx-auto w-full max-w-2xl">
    <EmptyState
      picture={ProjectIcon}
      title={<h1>{organization.name} has no projects yet</h1>}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <NewProjectLink organization={organization} />
          <Button
            variant="outline"
            size="lg"
            className="px-4"
            nativeButton={false}
            render={<Link to="/organization/members" />}
          >
            <InviteIcon /> Invite people
          </Button>
        </div>
      }
    >
      A project holds all services that work together. Everyone in this organization sees the projects you
      create here. Used Vittas before? <TextLink to="/organization/transfer">Import an export</TextLink>
    </EmptyState>
    <TrySample organizationId={organization.id} />
  </div>
)

/** For members, who can only wait for someone else to create one. */
const NoProjectsYet = ({ organization }: { organization: Organization }) => (
  <EmptyState picture={ProjectIcon} title={<h1>{organization.name} has no projects yet</h1>}>
    You will see them here once an owner or admin creates one.
  </EmptyState>
)

/** How many projects need someone. Their cards say why. */
function headline(summaries: ProjectSummary[]) {
  const situations = summaries.map(({ situation }) => situation)
  const wrong = situations.filter(isWrong).length
  if (wrong)
    return `${wrong} of ${count(summaries.length, 'project')} ${wrong === 1 ? 'needs' : 'need'} attention`
  const unchecked = situations.find(({ kind }) => kind === 'unchecked')
  if (unchecked) return titleOf(unchecked)
  return situations.every(({ kind }) => kind === 'fine')
    ? 'Everything looks fine'
    : 'No project needs attention'
}

type ProjectCardProps = { project: Project; summary: ProjectSummary; range: Range }

function ProjectCard({ project, summary, range }: ProjectCardProps) {
  const nameOf = useSpeedName()
  const { stats, trend, situation } = summary
  return (
    <Card>
      <div className="flex items-center gap-3 p-4">
        <ProjectMark name={project.name} className="size-9 text-base" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate leading-tight font-semibold">
            <Link to="/" search={searchForProject(project.slug, range)} className="row-link">
              {project.name}
            </Link>
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            {project.sample ? 'Sample data' : project.slug}
          </p>
        </div>
        <SparkLine
          values={trend}
          color="var(--time)"
          width={112}
          height={36}
          label={`p95 trend for ${project.name}`}
        />
      </div>
      <Services services={project.services} />
      <div className="flex flex-1 flex-col gap-4 p-4">
        <dl className="grid grid-cols-3 gap-4 tabular-nums">
          <Figure label={nameOf('p95')} value={stats.p95 === null ? 'No data' : ms(stats.p95)} />
          <Figure label="Failed" value={stats.errorRate === null ? 'No data' : percent(stats.errorRate)} />
          <Figure label="Requests" value={int(stats.count)} />
        </dl>
        {/* What is wrong comes after the name of the route, so a long one continues on the next line */}
        <ToneBadge
          tone={toneOf(situation)}
          className="mt-auto h-auto min-h-6 max-w-full self-start whitespace-normal"
        >
          <span className="min-w-0">{project.services.length > 0 ? titleOf(situation) : 'No trace yet'}</span>
        </ToneBadge>
      </div>
    </Card>
  )
}

/** On a wide screen they fit into two rows, so every card is equally tall. */
const SERVICES_SHOWN = 4

function Services({ services }: Pick<Project, 'services'>) {
  const rest = services.length - SERVICES_SHOWN
  return (
    <ul className="dot-grid flex min-h-28 flex-wrap content-center justify-center gap-2 border-y bg-background px-4 py-3">
      {services.slice(0, SERVICES_SHOWN).map(({ id, framework }) => (
        <li
          key={id}
          className="flex h-8 max-w-full items-center gap-1.5 border bg-card px-2.5 text-xs whitespace-nowrap"
        >
          <span className="truncate font-medium">{id}</span>
          <span className="text-muted-foreground">{frameworkLabel(framework)}</span>
        </li>
      ))}
      {rest > 0 && (
        <li className="flex h-8 items-center border bg-card px-2.5 text-xs text-muted-foreground">
          {rest} more
        </li>
      )}
      {services.length === 0 && (
        <li className="text-xs text-muted-foreground">Waiting for the first trace</li>
      )}
    </ul>
  )
}

const Figure = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="font-semibold">{value}</dd>
  </div>
)
