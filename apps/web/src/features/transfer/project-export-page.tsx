import { PageHeader, TextLink } from '~/components/page'
import { useProject } from '~/lib/scope'
import { ExportSteps } from './export-steps'

export function ProjectExportPage() {
  const project = useProject()
  if (project.sample)
    return (
      <PageHeader
        title="Export"
        note="This is sample data, so there is nothing to keep. You can create it again in any organization."
      />
    )
  return (
    // The file belongs to the previous project
    <div key={project.id}>
      <PageHeader
        title="Export"
        note={
          <>
            Everything in {project.name} as one file, to bring back later: its API keys, issues, deploys,
            uptime checks, alert rules and what your apps sent. For all projects at once, export{' '}
            <TextLink to="/organization/transfer">the organization</TextLink>.
          </>
        }
      />
      <ExportSteps
        of={{ project: project.slug }}
        secrets="The file has your data and the addresses of your webhooks, so it is encrypted."
        leftOut="The file has no people in it. It also leaves out public links, and what belongs to the whole organization, such as the monthly limit and alert rules for all projects."
      >
        <p>
          To bring the project back, open Export and import in the settings of any organization that you
          manage, and import the file there.
        </p>
        <p>
          The project is still here and goes on receiving data. If you want it gone, you can now{' '}
          <TextLink to="/settings/project" hash="delete">
            delete it
          </TextLink>
          .
        </p>
      </ExportSteps>
    </div>
  )
}
