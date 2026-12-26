import type { Dimension } from '@vitthas/contracts'
import type { ReactNode } from 'react'
import { RouteName } from '~/components/badges'
import { dimensionValue } from '~/lib/dimensions'
import { useProject } from '~/lib/scope'

/** What to call a part of the requests in a list and, as plain text, on a chart. */
export function useGroupName() {
  const { routes } = useProject()
  // The same path can exist in several services, such as a gateway that forwards requests
  const several = new Set(routes.map(({ service }) => service)).size > 1
  return (by: Dimension, name: string): { text: string; label: ReactNode } => {
    if (by !== 'route') {
      const text = dimensionValue(by, name)
      return { text, label: <span className="font-medium">{text}</span> }
    }
    const route = routes.find(({ id }) => id === name)
    if (!route) return { text: name, label: name }
    const { method, path, service } = route
    return {
      text: `${method} ${path}${several ? ` in ${service}` : ''}`,
      label: (
        <>
          <RouteName method={method} path={path} />
          {several && <span className="ml-3 text-xs text-muted-foreground">{service}</span>}
        </>
      ),
    }
  }
}
