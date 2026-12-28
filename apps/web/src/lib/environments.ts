import { onEnvironment } from '@vittas/core/format'
import { createContext, use } from 'react'

/** The environments that the project on the page gets requests from */
export const Environments = createContext<string[]>([])

/** Like `onEnvironment`, but says nothing about the only environment of a project. */
export function useOnEnvironment(): typeof onEnvironment {
  const known = use(Environments)
  return (name) => (known.some((other) => other !== name) ? onEnvironment(name) : '')
}
