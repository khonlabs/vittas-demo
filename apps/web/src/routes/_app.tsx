import { createFileRoute, Outlet, redirect, retainSearchParams, useMatches } from '@tanstack/react-router'
import { AppHeader } from '~/components/shell/app-header'
import { BottomBar } from '~/components/shell/bottom-bar'
import { CommandMenu } from '~/components/shell/command-menu'
import { FirstTracePage } from '~/features/onboarding/first-trace-page'
import { SampleTag } from '~/features/onboarding/sample-tag'
import { useShownProject } from '~/lib/area'
import { SeveralEnvironments } from '~/lib/environments'
import { queries } from '~/lib/queries'
import { scopeOf } from '~/lib/scope'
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
  search: { middlewares: [retainSearchParams(['project', 'organization', 'range', 'service'])] },
  // Done in beforeLoad, because child loaders must not fetch before the project is known
  beforeLoad: async ({ context, search, location }) => {
    await requireUser({ context, location })
    const { queryClient } = context
    const wanted = scopeOf(search)
    const [organizations, projects] = await Promise.all([
      queryClient.ensureQueryData(queries.organizations()),
      queryClient.ensureQueryData(queries.projects()),
    ])
    const project = projects.find((p) => p.slug === wanted.project)
    if (project) {
      if (project.sample === 'preparing')
        throw redirect({ to: '/projects/$project/preparing', params: { project: project.slug } })
      if (wanted.service !== 'all' && !project.services.some((s) => s.id === wanted.service))
        throw redirect({ to: '/', search: { project: project.slug, service: undefined } })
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
      // A link without a project stays on its page. An old link to a deleted project goes to the overview.
      throw wanted.project
        ? redirect({ to: '/', search: { project: first.slug, service: undefined, organization: undefined } })
        : redirect({
            to: location.pathname,
            search: { ...location.search, project: first.slug, organization: undefined },
            replace: true,
          })

    const organization = chosen ?? organizations[0]
    const opens = (organization ? OPENS_WITHOUT_PROJECT : OPENS_WITHOUT_ORGANIZATION).test(location.pathname)
    if (!opens || wanted.project || search.organization !== organization?.id)
      throw redirect({
        to: opens ? location.pathname : '/projects',
        search: { organization: organization?.id, project: undefined, service: undefined },
        replace: true,
      })
  },
  component: AppShell,
})

function AppShell() {
  const project = useShownProject()
  const worksWithoutData = useMatches({
    select: (matches) => matches.at(-1)?.staticData.worksWithoutData ?? false,
  })
  const waiting = project?.services.length === 0 && !worksWithoutData
  return (
    <SeveralEnvironments value={project !== undefined && project.environments.length > 1}>
      <a
        href="#main"
        className="sr-only z-50 bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <AppHeader note={project?.sample && <SampleTag project={project} />} />
      <main id="main" className="page-column pt-8 pb-28 lg:pt-10 lg:pb-24">
        {waiting ? <FirstTracePage /> : <Outlet />}
      </main>
      <BottomBar />
      <CommandMenu />
    </SeveralEnvironments>
  )
}
