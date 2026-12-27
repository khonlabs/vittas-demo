import type { Project } from '@vittas/contracts'
import { frameworkLabel } from '@vittas/semantics'

/** The frameworks a project uses, without duplicates. */
export const frameworksOf = (project: Project) =>
  [...new Set(project.services.map((s) => frameworkLabel(s.framework)))].join(', ')
