import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Organization, Project, ProjectSummary, Range } from '@vittas/contracts'
import { frameworkLabel } from '@vittas/semantics'
import { ToneBadge } from '~/components/badges'
import { SparkLine } from '~/components/charts/spark'
import { PageHeader } from '~/components/page'
import { ProjectMark } from '~/components/project-mark'
import { describeChange, VERDICT } from '~/components/route-change'
import { EmptyState, PageSkeleton, Stale } from '~/components/states'
import { Button, buttonVariants } from '~/components/ui/button'
import { InviteIcon, PlusIcon, ProjectIcon } from '~/icons'
import { count, int, ms, percent } from '~/lib/format'
import { queries } from '~/lib/queries'
import {
  scopeSearch,
  useCanEdit,
  useOrganization,
  useOrganizationIfAny,
  useProjectsIn,
  useScope,
} from '~/lib/scope'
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
      <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {projects.map((project) => {
          // A new project has no numbers until the next load
          const summary = data.find((s) => s.slug === project.slug)
          return summary && <ProjectCard key={project.id} project={project} summary={summary} range={range} />
        })}
      </ul>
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
      create here.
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

/** The most urgent thing across all projects. */
function headline(summaries: ProjectSummary[]) {
  const slower = summaries.filter((s) => s.insights.length > 0).length
  if (slower) return `Routes got worse after a deploy in ${slower} of ${count(summaries.length, 'project')}`
  const failing = summaries.filter((s) => s.openErrors > 0).length
  if (failing)
    return `${failing} of ${count(summaries.length, 'project')} ${failing === 1 ? 'has' : 'have'} open errors`
  return 'No open errors in any project'
}

type ProjectCardProps = { project: Project; summary: ProjectSummary; range: Range }

function ProjectCard({ project, summary, range }: ProjectCardProps) {
  const nameOf = useSpeedName()
  const { stats, trend, openErrors, insights } = summary
  return (
    <li className="relative flex flex-col overflow-hidden border bg-card transition-colors hover:border-input">
      <div className="flex items-center gap-3 p-4">
        <ProjectMark name={project.name} className="size-9 text-base" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate leading-tight font-semibold">
            <Link
              to="/"
              search={scopeSearch({ project: project.slug, range, service: 'all' })}
              className="row-link"
            >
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
        <Status insights={insights} openErrors={openErrors} />
      </div>
    </li>
  )
}

/** Fits two rows of short names, so every card is equally tall. */
const SERVICES_SHOWN = 4

function Services({ services }: Pick<Project, 'services'>) {
  const rest = services.length - SERVICES_SHOWN
  return (
    <ul className="dot-grid flex h-28 flex-wrap content-center justify-center gap-2 overflow-hidden border-y bg-background px-4">
      {services.slice(0, SERVICES_SHOWN).map(({ id, framework }) => (
        <li key={id} className="flex h-8 items-center gap-1.5 border bg-card px-2.5 text-xs">
          <span className="font-medium">{id}</span>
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

/** The most urgent route. The overview of the project has the rest. */
function Status({ insights: [worst, ...rest], openErrors }: Pick<ProjectSummary, 'insights' | 'openErrors'>) {
  return (
    <ul className="mt-auto flex flex-wrap gap-2">
      {worst && (
        <li className="max-w-full">
          <ToneBadge tone={VERDICT[worst.route.verdict].tone} className="max-w-full">
            <span className="truncate">
              {worst.route.method} {worst.route.path} {describeChange(worst.route)}
              {rest.length > 0 && `, ${rest.length} more`}
            </span>
          </ToneBadge>
        </li>
      )}
      <li>
        <ToneBadge tone={openErrors ? 'critical' : 'good'}>
          {openErrors ? count(openErrors, 'open error') : 'No open errors'}
        </ToneBadge>
      </li>
    </ul>
  )
}

const Figure = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="font-semibold">{value}</dd>
  </div>
)
