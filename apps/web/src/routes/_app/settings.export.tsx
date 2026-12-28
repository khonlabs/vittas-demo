import { createFileRoute } from '@tanstack/react-router'
import { ProjectExportPage } from '~/features/transfer/project-export-page'
import { queries } from '~/lib/queries'
import { findInProjects, scopeOf } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings/export')({
  staticData: { worksWithoutData: true },
  loaderDeps: ({ search }) => ({ project: scopeOf(search).project }),
  loader: async ({ context: { queryClient }, deps: { project } }) => {
    const found = await findInProjects(queryClient, (all) => all.find(({ slug }) => slug === project))
    // The API has no file of sample data
    if (!found?.sample) await queryClient.ensureQueryData(queries.exportContents({ project }))
  },
  head: () => ({ meta: [{ title: 'Export project | Vittas' }] }),
  component: ProjectExportPage,
})
