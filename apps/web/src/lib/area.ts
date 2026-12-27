import { useMatches } from '@tanstack/react-router'
import { useProjectIfAny } from './scope'

/** What a page is about: one project, a whole organization, the person who is signed in, or this installation. */
export type Area = 'project' | 'organization' | 'account' | 'server'

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Set once, on the route above all pages of the area. Pages without it are about one project. The header and the menu follow it. */
    area?: Area
  }
}

export function useArea(): Area {
  const hasProject = useProjectIfAny() !== undefined
  const area = useMatches({
    select: (matches) => matches.findLast(({ staticData }) => staticData.area)?.staticData.area,
  })
  return area ?? (hasProject ? 'project' : 'organization')
}

/** The project this page is about, if it is about one. */
export function useShownProject() {
  const project = useProjectIfAny()
  return useArea() === 'project' ? project : undefined
}
