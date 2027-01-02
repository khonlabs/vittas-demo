import type { QueryClient } from '@tanstack/react-query'
import {
  createFileRoute,
  notFound,
  type NotFoundRouteProps,
  Outlet,
  redirect,
  retainSearchParams,
  useMatches,
} from '@tanstack/react-router'
import type { Project } from '@vittas/contracts'
import { useState } from 'react'
import { AppHeader } from '~/components/shell/app-header'
import { BottomBar } from '~/components/shell/bottom-bar'
import { CommandMenu } from '~/components/shell/command-menu'
import { StatusBanner } from '~/components/shell/status-banner'
import { NotFound, ProjectNotFound } from '~/components/states'
import { FirstTracePage } from '~/features/onboarding/first-trace-page'
import { SampleTag } from '~/features/onboarding/sample-tag'
import { useShownProject } from '~/lib/area'
import { Environments } from '~/lib/environments'
import { awaitOnEnter } from '~/lib/page-loader'
import { queries } from '~/lib/queries'
import { findInProjects, projectWithSlug, scopeOf, useProjectIfAny, useScope } from '~/lib/scope'
import { ScopeSearchSchema } from '~/lib/search'
import { requireUser } from '~/lib/session'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Pages of a project that open even before it has received a trace. */
    worksWithoutData?: boolean
  }
}

/** Every area but the one of a project opens without one, so people can be invited first. */
const OPENS_WITHOUT_PROJECT = /^\/(projects|organization|account|server)(\/|$)/
/** What an account can do on its own. `/projects` then shows how to go on. */
const OPENS_WITHOUT_ORGANIZATION = /^\/(projects|account|server)(\/|$)/

/** Every page that needs a sign-in, whether it shows one project's data or manages something. */
export const Route = createFileRoute('/_app')({
  validateSearch: ScopeSearchSchema,
  // Filters follow along to every page without links having to pass them
  search: {
    middlewares: [retainSearchParams(['project', 'organization', 'environment', 'range', 'service'])],
  },
  // Done in beforeLoad, because child loaders must not fetch before the project is known
  beforeLoad: async ({ context, search, location }) => {
    await requireUser({ context, location })
    const { queryClient } = context
    const wanted = scopeOf(search)
    const [organizations, projects] = await Promise.all([
      queryClient.ensureQueryData(queries.organizations()),
      queryClient.ensureQueryData(queries.projects()),
    ])
    if (wanted.project) {
      const inList = (all: typeof projects) => projectWithSlug(all, wanted.project)
      const project = await findInProjects(queryClient, inList)
      if (!project) throw notFound()
      // The link is older than the slug
      if (project.slug !== wanted.project)
        throw redirect({
          to: location.pathname,
          search: { ...location.search, project: project.slug },
          hash: location.hash,
          replace: true,
        })
      if (project.sample === 'preparing')
        throw redirect({ to: '/projects/$project/preparing', params: { project: project.slug } })
      const hasService = (all: typeof projects) => inList(all)?.services.find((s) => s.id === wanted.service)
      if (wanted.service !== 'all' && !(await findInProjects(queryClient, hasService)))
        throw redirect({ to: '/', search: { project: project.slug, service: undefined } })
      const environment = await environmentFor(queryClient, project, search.environment)
      if (environment !== search.environment)
        throw redirect({
          to: location.pathname,
          search: { ...location.search, environment },
          replace: true,
        })
      return
    }

    // Open on real work first. The sample data is only for trying things out.
    const firstIn = (organizationId?: string) => {
      const candidates = projects.filter((p) => !organizationId || p.organizationId === organizationId)
      return candidates.find((p) => !p.sample) ?? candidates[0]
    }
    const chosen = organizations.find((o) => o.id === search.organization)
    const first = firstIn(chosen?.id)
    if (first)
      throw redirect({
        to: location.pathname,
        search: { ...location.search, project: first.slug, organization: undefined },
        replace: true,
      })

    const organization = chosen ?? organizations[0]
    const opens = (organization ? OPENS_WITHOUT_PROJECT : OPENS_WITHOUT_ORGANIZATION).test(location.pathname)
    if (!opens || search.organization !== organization?.id)
      throw redirect({
        to: opens ? location.pathname : '/projects',
        search: {
          organization: organization?.id,
          project: undefined,
          environment: undefined,
          service: undefined,
        },
        replace: true,
      })
  },
  // Every page asks whether Vittas itself works before it says that all is well, so the answer has to be there from the start
  loader: ({ context: { queryClient }, cause }) =>
    awaitOnEnter(cause, queryClient.prefetchQuery(queries.status())),
  component: AppPage,
  // It takes the place of the whole page when a page finds nothing, and the router says so in `isNotFound`.
  // For an address without a page it only takes the place of the outlet, so the shell is there already.
  notFoundComponent: ({ isNotFound }) => (isNotFound ? <AppPage isNotFound /> : <NotFound />),
})

/**
 * The environment that the URL names, when the project has it. Otherwise the main one, so tests on staging are not
 * mixed into its numbers. A project with one environment has nothing to choose, so its links leave it out.
 */
async function environmentFor(client: QueryClient, project: Project, wanted?: string) {
  const hasWanted = (projects: Project[]) =>
    projects.find((p) => p.slug === project.slug)?.environments.find((name) => name === wanted)
  if (wanted === 'all' || (wanted && (await findInProjects(client, hasWanted)))) return wanted
  return project.environments.length > 1 ? (project.mainEnvironment ?? 'all') : undefined
}

/** The link may name a project that nobody can open, or someone deletes the one that is open. The menu only leads to pages of that one. */
function AppPage({ isNotFound }: Partial<NotFoundRouteProps>) {
  const { project: wanted } = useScope()
  const project = useProjectIfAny()
  if (wanted && !project)
    return (
      <main>
        <ProjectNotFound />
      </main>
    )
  return <AppShell isNotFound={isNotFound} />
}

function AppShell({ isNotFound }: Partial<NotFoundRouteProps>) {
  const project = useShownProject()
  const worksWithoutData = useMatches({
    select: (matches) => matches.at(-1)?.staticData.worksWithoutData ?? false,
  })
  const { isWaiting, stopWaiting } = useFirstWait(project)
  return (
    <Environments value={project?.environments ?? []}>
      <a
        href="#main"
        className="sr-only z-50 bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <AppHeader note={project?.sample && <SampleTag project={project} />} />
      <main id="main" className="page-column pt-8 pb-28 lg:pt-10 lg:pb-24">
        <StatusBanner />
        {isNotFound ? (
          <NotFound />
        ) : project && isWaiting && !worksWithoutData ? (
          <FirstTracePage project={project} onDone={stopWaiting} />
        ) : (
          <Outlet />
        )}
      </main>
      <BottomBar />
      <CommandMenu />
    </Environments>
  )
}

/** A page that opened without any data waits for the first trace. It says that the trace is here until people go on from it. */
function useFirstWait(project: Project | undefined) {
  const path = useMatches({ select: (matches) => matches.at(-1)?.pathname })
  const here = `${project?.id} ${path}`
  const [waitedOn, setWaitedOn] = useState<string>()
  const waitsOn = project?.services.length === 0 || waitedOn === here ? here : undefined
  if (waitsOn !== waitedOn) setWaitedOn(waitsOn)
  return { isWaiting: waitsOn !== undefined, stopWaiting: () => setWaitedOn(undefined) }
}
