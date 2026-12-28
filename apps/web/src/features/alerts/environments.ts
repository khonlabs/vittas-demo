import type { Project } from '@vittas/contracts'

type Watched = Pick<Project, 'name' | 'environments' | 'mainEnvironment'>

/** What a rule for these projects can be limited to. */
export const environmentsOf = (projects: Watched[]) => [
  ...new Set(projects.flatMap(({ environments }) => environments)),
]

/** The projects where a rule for this environment would watch nothing. One that sent nothing yet can still turn out to have it. */
export const projectsWithout = (environment: string, projects: Watched[]) =>
  projects.filter(({ environments }) => environments.length > 0 && !environments.includes(environment))

/**
 * What a new rule starts with. Tests on staging should wake up nobody, so it is the environment that users are on.
 * Null, for all of them together, when there is nothing to choose or when something would be left out without anyone noticing.
 */
export function usualEnvironment(projects: Watched[]): string | null {
  if (environmentsOf(projects).length < 2) return null
  const connected = projects.filter(({ environments }) => environments.length > 0)
  const [main = null, ...others] = new Set(connected.map(({ mainEnvironment }) => mainEnvironment))
  return others.length === 0 ? main : null
}
