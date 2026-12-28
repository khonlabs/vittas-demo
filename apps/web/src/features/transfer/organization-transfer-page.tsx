import { PageHeader, Section, TextLink } from '~/components/page'
import { useOrganization } from '~/lib/scope'
import { ExportSteps } from './export-steps'
import { ImportSteps } from './import-steps'

/** For the people of one organization, who may not be the ones who run this installation. */
export function OrganizationTransferPage() {
  const organization = useOrganization()
  return (
    // A file that is being sent belongs to the previous organization
    <div key={organization.id}>
      <PageHeader
        title="Export and import"
        note="Take the projects of this organization with you before you stop using Vittas, and bring them back later. This works between any two installations, as long as the new one is not older."
      />
      <div className="space-y-section">
        <Section
          title="Export"
          note={`Every project of ${organization.name} as one file, with its API keys, issues, deploys, uptime checks, alert rules and what your apps sent. To take only one project, open Export in its settings.`}
        >
          <ExportSteps
            of={{ organization: organization.id }}
            secrets="The file has your data and the addresses of your webhooks, so it is encrypted."
            leftOut="The file has no people in it. It also leaves out invitations, public links, sample data and the key of your AI service."
          >
            <p>
              To come back, create an account and an organization in any installation of Vittas, then import
              the file on this page.
            </p>
            <p>
              Your projects are still here and go on receiving data. If you want them gone, delete them, and
              then <TextLink to="/organization">the organization</TextLink>.
            </p>
          </ExportSteps>
        </Section>
        <Section
          title="Import"
          note={`Adds the projects of a file to ${organization.name}. The file can be of an organization or of one project. What is here already stays as it is.`}
        >
          <ImportSteps
            into={organization}
            accountsNote="Nobody gets access through the file. Invite your team on the members page."
          >
            {() => (
              <div role="status" className="max-w-xl space-y-3">
                <p>
                  <strong className="font-semibold">
                    Everything new in the file is in {organization.name} now.
                  </strong>{' '}
                  If you used AI explanations,{' '}
                  <TextLink to="/organization/ai">connect your AI service</TextLink> again.
                </p>
                <p>
                  <TextLink to="/projects">Go to the projects</TextLink>
                </p>
              </div>
            )}
          </ImportSteps>
        </Section>
      </div>
    </div>
  )
}
