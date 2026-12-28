import { CodeBlock } from '~/components/code-block'
import { PageHeader, Section, TextLink } from '~/components/page'
import { ExportSteps } from './export-steps'
import { ImportSteps, lostSettingsNote } from './import-steps'

export const TransferPage = () => (
  <>
    <PageHeader
      title="Export and import"
      note="Take everything with you when you stop using Vittas for a while or move it to another machine, and bring it back later. A newer version can import a file from an older one."
    />
    <div className="space-y-section">
      <Section
        title="Export"
        note="Everything in this installation as one file: accounts, organizations, projects, settings, issues, uptime checks, alert rules and what your apps sent. Owners and admins can export only their own organization in its settings."
      >
        <ExportSteps
          of="installation"
          secrets="The file has your API keys and settings, so it is encrypted."
          leftOut="The file leaves out open invitations, public links and connected AI assistants, because they only work with this installation."
        >
          <p>
            To take a break from Vittas, you can now remove it with all its data. Run this command in the
            folder where it is installed.
          </p>
          <CodeBlock title="Terminal" code="docker compose down --volumes" />
          <p>To come back, install Vittas again and choose Import an export on its first page.</p>
        </ExportSteps>
      </Section>
      <Section
        title="Import"
        note="Adds the organizations of a file to this installation. What is here already stays as it is."
      >
        <ImportSteps accountsNote="People who have an account here keep it, with the password they have now. Everyone else gets the account from the file.">
          {(done) => (
            <div role="status" className="max-w-xl space-y-3">
              <p>
                <strong className="font-semibold">Everything in the file is here now.</strong>{' '}
                {lostSettingsNote(done)}
              </p>
              <p>
                <TextLink to="/projects">Go to the projects</TextLink>
              </p>
            </div>
          )}
        </ImportSteps>
      </Section>
    </div>
  </>
)
