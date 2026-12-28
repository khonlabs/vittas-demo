import { onEnvironment } from '@vittas/core/format'
import { createContext, use } from 'react'

/** True in a project with several environments. There, a service and a version don't tell where something runs. */
export const SeveralEnvironments = createContext(false)

/** Like `onEnvironment`, but says nothing in a project with one environment. */
export function useOnEnvironment(): typeof onEnvironment {
  return use(SeveralEnvironments) ? onEnvironment : () => ''
}
