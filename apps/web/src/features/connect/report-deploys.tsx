import { CodeBlock } from '~/components/code-block'
import { Code } from '~/components/code-text'
import { Section } from '~/components/page'
import { reportCommand } from './snippets'

/** For people who want to see the commit of a deploy, which traces don't have. */
export const ReportDeploys = ({ endpoint }: { endpoint: string }) => (
  <Section
    id="report-deploys"
    title="Report deploys from CI"
    note="Optional. Vittas notices new versions by itself, and a report adds the commit, the author and the changed files."
  >
    <div className="max-w-3xl space-y-3">
      <CodeBlock title="After each deploy" code={reportCommand(endpoint)} />
      <p className="text-pretty text-muted-foreground">
        Change <Code>my-api</Code> to the name of your service, and keep the API key in a secret of your CI
        called <Code>VITTAS_API_KEY</Code>. The version has to be the one that your app sends as{' '}
        <Code>service.version</Code>, or it shows up as another deploy. If the service runs in several
        environments, add <Code>environment</Code>.
      </p>
    </div>
  </Section>
)
