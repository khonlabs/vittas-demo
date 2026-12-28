import { deployedTo } from '@vittas/core/format'
import { createContext, use } from 'react'

/** True in a project that is deployed to several environments. There, a service and a version don't tell which deploy it is. */
export const SeveralEnvironments = createContext(false)

/** Like `deployedTo`, but says nothing in a project with one environment. */
export function useDeployedTo(): typeof deployedTo {
  return use(SeveralEnvironments) ? deployedTo : () => ''
}
