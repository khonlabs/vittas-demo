import { createFileRoute, redirect } from '@tanstack/react-router'
import { ConnectProjectPage } from '~/features/onboarding/connect-project-page'
import { queries } from '~/lib/queries'
import { findInProjects, loadCanEdit } from '~/lib/scope'
import { requireUser } from '~/lib/session'

export const Route = createFileRoute('/_focus/projects/$project/connect')({
  beforeLoad: requireUser,
  loader: async ({ context: { queryClient }, params: { project: slug } }) => {
    const project = await findInProjects(queryClient, (all) => all.find((found) => found.slug === slug))
    // The overview knows what to show for anything else, also for a project that is gone
    if (!project || project.services.length > 0 || !(await loadCanEdit(queryClient, { project: slug })))
      throw redirect({ to: '/', search: { project: slug }, replace: true })
    await queryClient.ensureQueryData(queries.connection(slug))
  },
  head: () => ({ meta: [{ title: 'Connect your app | Vittas' }] }),
  component: ConnectProjectPage,
})
