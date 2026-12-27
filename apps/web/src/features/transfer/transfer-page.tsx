import { PageHeader, Section, TextLink } from '~/components/page'
import { ExportSection } from './export-section'
import { ImportSteps, lostSettingsNote } from './import-steps'

export const TransferPage = () => (
  <>
    <PageHeader
      title="Export and import"
      note="Take everything with you when you stop using Vitthas for a while or move it to another machine, and bring it back later. A newer version can import a file from an older one."
    />
    <div className="space-y-section">
      <ExportSection />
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
