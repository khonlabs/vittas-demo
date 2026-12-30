import { type QueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { isAtLeast, type Project, type Range } from '@vittas/contracts'
import { pause, resume } from '@vittas/core/time-range'
import { queries } from './queries'
import type { Scope, ScopeSearch } from './search'

const DEFAULT = { range: '6h', service: 'all' } as const

/**
 * The `_app` route makes sure the URL always names a project, except in an organization without any.
 * It also names the environment when the project has several, so a link never shows someone the numbers of another one.
 */
export const scopeOf = ({ project = '', environment = 'all', range, service }: ScopeSearch): Scope => ({
  project,
  environment,
  range: range ?? DEFAULT.range,
  service: service ?? DEFAULT.service,
})

/** What goes in the URL. Defaults are left out to keep links short. */
const inUrl = ({ range, service }: Pick<Scope, 'range' | 'service'>): ScopeSearch => ({
  range: range === DEFAULT.range ? undefined : range,
  service: service === DEFAULT.service ? undefined : service,
})

/** Opens another project. Keeps the time range, but clears the environment and the service, which belong to the old project. */
export const searchForProject = (project: string, range: Range): ScopeSearch => ({
  project,
  environment: undefined,
  ...inUrl({ range, service: DEFAULT.service }),
})

export const useScope = () => scopeOf(useSearch({ from: '/_app' }))

/** Changes a filter on the same page. The selected area and page number belong to the old range, so they are cleared. */
const RESET = { page: undefined, from: undefined, to: undefined, min: undefined, max: undefined }

/** The filtered route may not pass through the service just selected. */
const resetFor = (patch: Partial<Scope>) =>
  patch.service && patch.service !== DEFAULT.service ? { ...RESET, route: undefined } : RESET

export function useSetScope() {
  const navigate = useNavigate()
  return ({ environment, ...patch }: Partial<Omit<Scope, 'project'>>) =>
    navigate({
      to: '.',
      replace: true,
      resetScroll: false,
      search: (prev) => ({
        ...prev,
        ...resetFor(patch),
        ...inUrl({ ...scopeOf(prev), ...patch }),
        environment: environment ?? prev.environment,
      }),
    })
}

/** Stops the page at this moment, and lets it follow the clock again. */
export function useClock() {
  const navigate = useNavigate()
  const setScope = useSetScope()
  const { range } = useScope()
  return {
    // Keeps the selected area and page number, because the same requests stay on the screen
    pause: () =>
      navigate({
        to: '.',
        replace: true,
        resetScroll: false,
        search: (prev) => ({ ...prev, range: pause(range) }),
      }),
    resume: () => setScope({ range: resume(range) }),
  }
}

/** Goes to another project's overview. */
export function useSwitchProject() {
  const navigate = useNavigate()
  const { range } = useScope()
  return (project: string) =>
    navigate({
      to: '/',
      search: { ...searchForProject(project, range), organization: undefined },
    })
}

/** The projects of every organization the user is in. */
export const useProjects = () => useSuspenseQuery(queries.projects()).data

export const useProjectsIn = (organizationId: string) =>
  useProjects().filter((project) => project.organizationId === organizationId)

/** The project that a link means, which can have a slug from before it was changed. The API finds it the same way. */
export const projectWithSlug = (projects: Project[], slug: string | undefined) =>
  projects.find((project) => project.slug === slug) ??
  projects.find(({ formerSlugs }) => slug !== undefined && formerSlugs.includes(slug))

/** For parts that also show in an organization without projects, such as the menu. */
export function useProjectIfAny() {
  const { project } = useScope()
  return projectWithSlug(useProjects(), project)
}

/** The current project. The `_app` route makes sure it exists on every page that shows data. */
export const useProject = () => useProjectIfAny()!

export const useOrganizations = () => useSuspenseQuery(queries.organizations()).data

/** For parts that also show to someone who has an account and nothing else yet, such as the menu. */
export function useOrganizationIfAny() {
  const { organization } = useSearch({ from: '/_app' })
  const id = useProjectIfAny()?.organizationId ?? organization
  return useOrganizations().find((o) => o.id === id)
}

/** The organization of the current project, or the one in the URL while there is no project. */
export const useOrganization = () => useOrganizationIfAny()!

/** Members only look, so whatever changes something is hidden from them. The API refuses it as well. */
export function useCanEdit() {
  const organization = useOrganizationIfAny()
  return organization !== undefined && isAtLeast(organization.role, 'admin')
}

/** For loaders. What `find` misses may be newer than the list that this tab has, so then it is read once more. */
export async function findInProjects<T>(
  client: QueryClient,
  find: (projects: Project[]) => T | undefined,
): Promise<T | undefined> {
  return (
    find(await client.ensureQueryData(queries.projects())) ??
    find(await client.fetchQuery({ ...queries.projects(), staleTime: 0 }))
  )
}

/** Like `useOrganization`, but for loaders. */
export async function loadOrganizationId(client: QueryClient, { project, organization }: ScopeSearch) {
  const projects = await client.ensureQueryData(queries.projects())
  return projectWithSlug(projects, project)?.organizationId ?? organization ?? ''
}

/** Like `useCanEdit`, but for loaders. */
export async function loadCanEdit(client: QueryClient, search: ScopeSearch) {
  const [id, organizations] = await Promise.all([
    loadOrganizationId(client, search),
    client.ensureQueryData(queries.organizations()),
  ])
  const role = organizations.find((organization) => organization.id === id)?.role
  return role !== undefined && isAtLeast(role, 'admin')
}
